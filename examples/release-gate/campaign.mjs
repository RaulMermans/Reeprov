#!/usr/bin/env node
/**
 * An evaluation campaign: every version of the agent, over every case, several times.
 *
 *   node campaign.mjs --dataset refund-cases@1 --suite refund-checks@1 --repeat 2 approved regressed fixed outage
 *
 * The agent runs here. Reeprov records the runs and grades them, so all versions
 * are measured with the same released suite and dataset. Needs the variables of
 * `run-cases.mjs`. Writes `campaign.json`.
 */

import { execFileSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { values: options, positionals: versions } = parseArgs({ allowPositionals: true, options: {
  dataset: { type: "string" }, suite: { type: "string" }, repeat: { type: "string", default: "1" },
} });
const [dataset_id, dataset_version] = options.dataset.split("@");
const [suite_id, suite_version] = options.suite.split("@");

const results = [];
for (const version of versions) {
  for (let repetition = 1; repetition <= Number(options.repeat); repetition++) {
    const file = `runs-campaign-${version}-${repetition}.json`;
    execFileSync(process.execPath, ["run-cases.mjs", "--config", `config/${version}.json`, "--dataset", options.dataset, "--out", file]);
    const runs = JSON.parse(await readFile(file, "utf8"));
    await rm(file);
    const response = await fetch(`${process.env.REEPROV_URL}/api/evals/runs`, {
      method: "POST", redirect: "error", headers: { "content-type": "application/json", "x-reeprov-key": process.env.REEPROV_GATE_KEY },
      body: JSON.stringify({ suite_id, suite_version, dataset_id, dataset_version, case_runs: Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id })) }),
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(`Evaluation: HTTP ${response.status} ${answer.message ?? answer.error}`);
    const { evaluation_run_id, status, summary } = answer.evaluation_run;
    results.push({ version, repetition, evaluation_run_id, status, verdict: summary.suite_verdict, pass_rate: summary.pass_rate, runs });
    console.log(`${version} #${repetition}: ${summary.suite_verdict}, ${Math.round(summary.pass_rate * 100)}% of the checks passed`);
  }
}
await writeFile("campaign.json", `${JSON.stringify({ dataset: options.dataset, suite: options.suite, results }, null, 2)}\n`);
