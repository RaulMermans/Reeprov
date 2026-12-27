#!/usr/bin/env node
/**
 * One-time setup by the owner of the Reeprov instance. Never run it in the pipeline.
 *
 *   node setup.mjs                          project, keys, suite and dataset
 *   node setup.mjs --baseline runs.json     approves these runs as the baseline
 *
 * Needs REEPROV_URL, REEPROV_PROJECT_ID and the owner's REEPROV_ACCESS_KEY.
 * The first form writes three keys to `keys.env`: two for the pipeline and one
 * that only reads. Move them to where they are used and delete the file.
 */

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { REEPROV_URL, REEPROV_ACCESS_KEY, REEPROV_PROJECT_ID: project_id } = process.env;
const { values: options } = parseArgs({ options: { baseline: { type: "string" } } });
const json = async (file) => JSON.parse(await readFile(`${import.meta.dirname}/${file}`, "utf8"));

async function post(path, body) {
  const response = await fetch(`${REEPROV_URL}${path}`, {
    method: "POST", redirect: "error", headers: { "content-type": "application/json", "x-reeprov-key": REEPROV_ACCESS_KEY }, body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${answer.message ?? answer.error ?? ""}`);
  return answer;
}

if (options.baseline) {
  const runs = JSON.parse(await readFile(options.baseline, "utf8"));
  const case_runs = Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id }));
  const dataset = { dataset_id: "refund-cases", dataset_version: 1 };
  // A gate looks for what got worse. What the baseline already fails would never block a release.
  const { evaluation_run: { summary } } = await post("/api/evals/runs", { suite_id: "refund-checks", suite_version: 1, ...dataset, case_runs });
  if (summary.suite_verdict !== "PASSED") throw new Error(`These runs do not pass the suite themselves: ${summary.verdict_reason}`);
  const { baseline } = await post("/api/baselines", {
    project_id, eval_suite_id: "refund-checks", eval_suite_version: 1, ...dataset, case_runs, approval_reason: "First approved version",
  });
  console.log(baseline.baseline_id);
} else {
  const { rawIngestKey } = await post("/api/projects", { id: project_id, name: project_id });
  const gate = await post(`/api/projects/${project_id}/credentials`, { role: "gate", label: "ci" });
  const read = await post(`/api/projects/${project_id}/credentials`, { role: "read", label: "status page" });
  await post("/api/evals/suites", { ...(await json("suite.json")), project_id });
  await post("/api/evals/datasets", { ...(await json("dataset.json")), project_id });
  await writeFile("keys.env", `REEPROV_INGEST_KEY=${rawIngestKey}\nREEPROV_GATE_KEY=${gate.key}\nREEPROV_READ_KEY=${read.key}\n`, { mode: 0o600, flag: "wx" });
  console.log("Suite refund-checks@1 and dataset refund-cases@1 are stored. The keys are in keys.env.");
}
