#!/usr/bin/env node
/**
 * Shows on an empty server that the gate works: the regressed version is refused,
 * the corrected one is accepted, and an incomplete one is not decided.
 *
 *   node check.mjs
 *
 * Needs REEPROV_URL and the owner's REEPROV_ACCESS_KEY of a server for tests.
 * It creates a project there, and deletes it when everything went as expected.
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { REEPROV_URL, REEPROV_ACCESS_KEY, ...inherited } = process.env;
const project = `refund-check-${Date.now().toString(36)}`;
const work = await mkdtemp(join(tmpdir(), "refund-check-"));
const run = (env, script, ...args) => execFileSync(process.execPath, [join(import.meta.dirname, script), ...args], {
  cwd: work, encoding: "utf8", env: { ...inherited, REEPROV_URL, REEPROV_PROJECT_ID: project, ...env },
}).trim();
const owner = { REEPROV_ACCESS_KEY };

try {
  run(owner, "setup.mjs");
  const keys = Object.fromEntries((await readFile(join(work, "keys.env"), "utf8")).trim().split("\n").map((line) => line.split("=")));
  const record = async (config) => {
    run(keys, "run-cases.mjs", "--config", join(import.meta.dirname, "config", `${config}.json`), "--dataset", "refund-cases@1", "--out", `runs-${config}.json`);
    return JSON.parse(await readFile(join(work, `runs-${config}.json`), "utf8"));
  };
  await record("approved");
  const baseline_id = run(owner, "setup.mjs", "--baseline", "runs-approved.json");

  const decide = async (runs) => {
    const case_runs = Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id }));
    const response = await fetch(`${REEPROV_URL}/api/regressions/gate`, {
      method: "POST", redirect: "error", body: JSON.stringify({ baseline_id, case_runs }),
      headers: { "content-type": "application/json", "x-reeprov-key": keys.REEPROV_GATE_KEY },
    });
    return response.json();
  };
  const fixed = await record("fixed");
  const [missing] = Object.keys(fixed);
  const expected = [
    ["regressed", await record("regressed"), 1],
    ["fixed", fixed, 0],
    [`fixed, without the case ${missing}`, Object.fromEntries(Object.entries(fixed).slice(1)), 2],
  ];
  for (const [name, runs, exit_code] of expected) {
    const decision = await decide(runs);
    console.log(`${name}: ${decision.status}, exit code ${decision.exit_code} ${JSON.stringify(decision.reason_codes ?? decision.error)}`);
    if (decision.exit_code !== exit_code) throw new Error(`${name}: expected exit code ${exit_code}`);
  }
  const deleted = await fetch(`${REEPROV_URL}/api/projects/${project}?confirmation=${project}`, { method: "DELETE", headers: { "x-reeprov-key": REEPROV_ACCESS_KEY } });
  if (!deleted.ok) throw new Error(`The project ${project} is still there: HTTP ${deleted.status}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
