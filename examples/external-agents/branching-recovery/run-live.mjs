#!/usr/bin/env node
/**
 * Live run of the branching and recovery agent. Only the public SDK is used.
 *
 * Env: REEPROV_URL, REEPROV_INGEST_KEY, REEPROV_PROJECT_ID; ORDER_POLICY (JSON over the
 * baseline policy); ORDER_STOCK_OUTAGE (failing calls to the primary stock service, default 1).
 * Writes really go to ./outbox, so an unintended live side effect is visible.
 * Prints one JSON line: { run_id, output, acks }.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { ReeprovClient, createCapturingDependencies } from "@reeprov/client";
import { STEPS, createHostAdapter, scriptedModel } from "./adapter.mjs";

const failure = (code, message) => Object.assign(new Error(message), { code });
const write = async (tool, args) => {
  await mkdir("outbox", { recursive: true });
  await appendFile("outbox/writes.jsonl", `${JSON.stringify({ tool, args })}\n`);
};
const STOCK = { sku: "SKU-7", on_hand: 6, safety_stock: 5 };
let outage = Number(process.env.ORDER_STOCK_OUTAGE ?? 1);
let conflicts = 1;

const live = {
  callModel: scriptedModel,
  async callTool({ name, args }) {
    switch (name) {
      case "get_order": return { order_id: args.order_id, sku: "SKU-7", quantity: 4 };
      case "check_stock":
        if (outage-- > 0) throw failure("TIMEOUT", "The stock service did not answer in time.");
        return STOCK;
      case "check_stock_replica": return STOCK;
      case "reserve_stock":
        if (conflicts-- > 0) throw failure("CONFLICT", "Another reservation holds the lock.");
        await write(name, args);
        return { reservation_id: `RSV-${args.order_id}` };
      case "create_backorder": await write(name, args); return { backorder_id: `BO-${args.order_id}` };
      case "send_message": await write(name, args); return null;
      default: throw new Error(`unknown tool ${name}`);
    }
  },
};

const client = new ReeprovClient({ projectId: process.env.REEPROV_PROJECT_ID ?? "branching-recovery", workflowId: "order_fulfilment", failOpen: false });
const adapter = createHostAdapter();
const input = { order_id: "ORD-31", policy: JSON.parse(process.env.ORDER_POLICY ?? "{}") };
const { run_id } = await client.startRun({ summary: `Fulfil ${input.order_id}` });
let step;
const deps = createCapturingDependencies(client, run_id, live, { currentNode: () => step });
const acks = [];
const checkpoint = async (checkpoint_id, position, index, state) => acks.push(await client.registerCheckpoint({
  run_id, checkpoint_id, position, state, adapter: adapter.identity,
  step_id: STEPS[index], step_index: index,
  resume_step_index: position === "BEFORE_STEP" ? index : index + 1,
  resume_step_id: STEPS[position === "BEFORE_STEP" ? index : index + 1],
}));

const state = adapter.initialState(input);
await checkpoint("start", "BEFORE_STEP", 0, state);
try {
  const { output } = await adapter.run({
    state, fromStepIndex: 0, deps,
    hooks: {
      onStepStart: (_index, id) => { step = id; },
      onStepComplete: (index, id, after) => (id === "check_stock" ? checkpoint("after_stock", "AFTER_STEP", index, after) : undefined),
    },
  });
  acks.push(await client.completeRun({ run_id, summary: output.route, output }));
  console.log(JSON.stringify({ run_id, output, acks: acks.map(({ ok, status, code }) => ({ ok, status, code })) }));
} catch (error) {
  await client.failRun({ run_id, error_summary: error.message });
  console.log(JSON.stringify({ run_id, error: error.message, code: error.code }));
  process.exitCode = 1;
}
