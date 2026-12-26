#!/usr/bin/env node
/** Env: REEPROV_URL, REEPROV_INGEST_KEY, REEPROV_PROJECT_ID. Prints { run_id, output }. */
import { ReeprovClient, createCapturingDependencies } from "@reeprov/client";
import { createHostAdapter } from "./adapter.mjs";

// Your real tools and model go here.
const live = {
  callTool: async () => ({ celsius: 4 }),
  callModel: async () => "Yes, take a coat.",
};

const client = new ReeprovClient({ projectId: process.env.REEPROV_PROJECT_ID ?? "minimal", workflowId: "minimal", failOpen: false });
const adapter = createHostAdapter();
const { run_id } = await client.startRun({ summary: "Coat question" });
const state = adapter.initialState({ city: "Ghent" });
await client.registerCheckpoint({
  run_id, checkpoint_id: "start", position: "BEFORE_STEP", step_id: adapter.steps[0], step_index: 0, resume_step_index: 0, state, adapter: adapter.identity,
});
const { output } = await adapter.run({ state, fromStepIndex: 0, deps: createCapturingDependencies(client, run_id, live) });
await client.completeRun({ run_id, summary: "answered", output });
console.log(JSON.stringify({ run_id, output }));
