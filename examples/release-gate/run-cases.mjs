#!/usr/bin/env node
/**
 * Runs the agent once for every case of a released dataset and records the runs.
 *
 *   node run-cases.mjs --config config/fixed.json --dataset refund-cases@1 --out runs.json
 *
 * Needs REEPROV_URL, REEPROV_PROJECT_ID, REEPROV_INGEST_KEY to record and
 * REEPROV_GATE_KEY to read the dataset. Writes {"<case id>": "<run id>"}.
 */

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { ReeprovClient } from "@reeprov/client";
import { createTools, runAgent } from "./agent.mjs";

const { values: options } = parseArgs({ options: {
  config: { type: "string" }, dataset: { type: "string" }, out: { type: "string", default: "runs.json" },
} });
const [datasetId, version] = options.dataset.split("@");
const config = JSON.parse(await readFile(options.config, "utf8"));

const answer = await fetch(`${process.env.REEPROV_URL}/api/evals/datasets?id=${encodeURIComponent(datasetId)}&version=${version}`, {
  headers: { "x-reeprov-key": process.env.REEPROV_GATE_KEY }, redirect: "error",
});
if (!answer.ok) throw new Error(`Cannot read dataset ${options.dataset}: HTTP ${answer.status}`);
const { dataset } = await answer.json();

// Here a run that was not recorded is an error. In production, leave failOpen on.
const reeprov = new ReeprovClient({ workflowId: "refund-agent", failOpen: false });
const runs = {};
for (const { case_id, input } of dataset.cases) {
  const { run_id } = await reeprov.startRun({ summary: case_id });
  const tools = createTools([], config);
  const callTool = async (name, args) => {
    const output = await tools[name](args);
    await reeprov.toolCallCompleted({ run_id, tool_name: name, arguments: args, output, permission_class: name === "issue_refund" ? "external_side_effect" : "read_only" });
    return output;
  };
  try {
    const output = await runAgent(input, config, callTool);
    await reeprov.completeRun({ run_id, summary: output.decision, output });
  } catch (error) {
    await reeprov.failRun({ run_id, error_summary: error.message });
  }
  runs[case_id] = run_id;
}
await writeFile(options.out, `${JSON.stringify(runs, null, 2)}\n`);
console.log(`Recorded ${Object.keys(runs).length} cases of ${dataset.dataset_id}@${dataset.version} with configuration ${config.version}.`);
