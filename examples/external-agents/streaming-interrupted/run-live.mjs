#!/usr/bin/env node
/**
 * Live run of the streaming and interruption agent. Only the public SDK is used.
 *
 * Env: REEPROV_URL, REEPROV_INGEST_KEY, REEPROV_PROJECT_ID; WRITER_CONFIG (JSON over the config);
 * WRITER_SCENARIO:
 *   broken-stream (default)  the review stream breaks after 4 chunks and is continued
 *   killed                   the process dies in the middle of the review stream
 *   uncertain-publish        the publish call ends without an answer
 * Writes really go to ./outbox, so an unintended live side effect is visible.
 * Prints { run_id } when the run starts and { run_id, output, acks } when it ends.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { ReeprovClient, createCapturingDependencies } from "@reeprov/client";
import { STEPS, createHostAdapter, scriptedStream } from "./adapter.mjs";

const scenario = process.env.WRITER_SCENARIO ?? "broken-stream";

const live = {
  async callModel() { throw new Error("This agent only streams."); },
  async *streamModel(request) {
    let sent = 0;
    for await (const chunk of scriptedStream(request)) {
      if (request.model === "reviewer-v1" && request.continue_after === 0 && sent === 4) {
        if (scenario === "killed") process.kill(process.pid, "SIGKILL");
        if (scenario === "broken-stream") throw Object.assign(new Error("The connection was reset."), { code: "STREAM_BROKEN" });
      }
      sent++;
      yield chunk;
    }
  },
  async callTool({ name, args }) {
    if (name === "get_facts") return { claim: "The glacier retreated 40 metres", year: 2024 };
    if (name !== "publish_article") throw new Error(`unknown tool ${name}`);
    await mkdir("outbox", { recursive: true });
    await appendFile("outbox/writes.jsonl", `${JSON.stringify({ tool: name, args })}\n`);
    if (scenario === "uncertain-publish") throw Object.assign(new Error("No answer from the publisher."), { code: "NO_ANSWER", outcomeUnknown: true });
    return { url: "https://articles.example/glacier" };
  },
};

const client = new ReeprovClient({ projectId: process.env.REEPROV_PROJECT_ID ?? "streaming-interrupted", workflowId: "article_writer", failOpen: false });
const adapter = createHostAdapter();
const { run_id } = await client.startRun({ summary: "Write about the glacier" });
console.log(JSON.stringify({ run_id }));
let step;
const deps = createCapturingDependencies(client, run_id, live, { currentNode: () => step });
const acks = [];
const checkpoint = async (checkpoint_id, position, index, state) => acks.push(await client.registerCheckpoint({
  run_id, checkpoint_id, position, state, adapter: adapter.identity,
  step_id: STEPS[index], step_index: index,
  resume_step_index: position === "BEFORE_STEP" ? index : index + 1,
  resume_step_id: STEPS[position === "BEFORE_STEP" ? index : index + 1],
}));

const state = adapter.initialState({ topic: "the glacier", config: JSON.parse(process.env.WRITER_CONFIG ?? "{}") });
await checkpoint("start", "BEFORE_STEP", 0, state);
try {
  const { output } = await adapter.run({
    state, fromStepIndex: 0, deps,
    hooks: {
      onStepStart: (_index, id) => { step = id; },
      onStepComplete: (index, id, after) => (id === "draft" ? checkpoint("after_draft", "AFTER_STEP", index, after) : undefined),
    },
  });
  acks.push(await client.completeRun({ run_id, summary: output.publication, output }));
  console.log(JSON.stringify({ run_id, output, acks: acks.map(({ ok, status, code }) => ({ ok, status, code })) }));
} catch (error) {
  await client.failRun({ run_id, error_summary: error.message });
  console.log(JSON.stringify({ run_id, error: error.message }));
  process.exitCode = 1;
}
