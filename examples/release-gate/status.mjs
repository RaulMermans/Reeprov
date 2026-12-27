#!/usr/bin/env node
/**
 * What another application can show about recorded runs, with a key that only reads.
 *
 *   node status.mjs runs.json
 *
 * Needs REEPROV_URL and REEPROV_READ_KEY. The run ids are what connects a record
 * of your own to Reeprov: this file has them from `run-cases.mjs`.
 */

import { readFile } from "node:fs/promises";

async function get(path) {
  const response = await fetch(`${process.env.REEPROV_URL}${path}`, { headers: { "x-reeprov-key": process.env.REEPROV_READ_KEY }, redirect: "error" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

const { api } = await get("/api/contracts");
if (api.version !== "1") throw new Error(`This program knows version 1 of the API. The server has version ${api.version}.`);

const runs = JSON.parse(await readFile(process.argv[2] ?? "runs.json", "utf8"));
for (const [caseId, runId] of Object.entries(runs)) {
  const run = await get(`/api/runs/${encodeURIComponent(runId)}/reliability`);
  // The verdicts over the whole dataset that this run was a case of.
  const verdicts = run.evaluations.filter((e) => e.case_id).map((e) => `${e.suite_id} ${e.verdict}`).join(", ") || "not evaluated";
  const gates = run.gates.map((g) => `${g.status}${g.candidate_ref ? ` (${g.candidate_ref})` : ""}`).join(", ") || "no release decision";
  console.log(`${caseId}: ${run.status}, evidence ${run.evidence.state.toLowerCase()}; ${verdicts}; ${gates}`);
}
