#!/usr/bin/env node
/**
 * The pipeline's test step: runs the agent on every case through the Moody Blues
 * proxy, exports each session as a bundle, and pushes it to Reeprov.
 *
 *   node run-cases.mjs --behavior careful --out runs.json
 *
 * `runs.json` maps each case to its run, for `reeprov-gate.mjs --cases`.
 * Needs `moody-blues` and its Python on the PATH, and ORDERS_SERVER, the command
 * that starts the MCP server. REEPROV_INGEST_KEY is a key of one project.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";

const { REEPROV_URL, REEPROV_PROJECT_ID, ORDERS_SERVER } = process.env;
const { values: options } = parseArgs({
  options: {
    behavior: { type: "string", default: "careful" },
    out: { type: "string" },
    /** `case=cassette`: answers this case from a recording instead of the server. */
    replay: { type: "string", multiple: true, default: [] },
    /** `case=behavior`: another behavior for this case. */
    only: { type: "string", multiple: true, default: [] },
  },
});
const pairs = (list) => Object.fromEntries(list.map((entry) => entry.split("=")));
const [replays, behaviors] = [pairs(options.replay), pairs(options.only)];
const work = `${options.out}.evidence`;
mkdirSync(work);

const { cases } = JSON.parse(readFileSync("dataset.json", "utf8"));
const run = async (file, args) => (await promisify(execFile)(file, args)).stdout.trim();

/** One case, from the agent to the run in Reeprov. Any command that fails stops the pipeline. */
async function runCase({ case_id, input }) {
  const [ledger, bundle] = [join(work, `${case_id}.jsonl`), join(work, `${case_id}.json`)];
  const source = replays[case_id] ? ["--replay", replays[case_id]] : ["--target", ORDERS_SERVER];
  const message = await run("python", ["agent.py", "--behavior", behaviors[case_id] ?? options.behavior, "--plan", input.plan, "--ledger", ledger, ...source]);
  await run("moody-blues", ["proxy-export", "--ledger", ledger, "--claim", message, "--out", bundle]);
  await run("moody-blues", ["proxy-push", "--bundle", bundle, "--url", `${REEPROV_URL}/api/v1/traces`, "--token-env", "REEPROV_INGEST_KEY"]);
  const { bundle_id, verdict } = JSON.parse(readFileSync(bundle, "utf8"));
  // proxy-push does not show the answer, but a run's id follows from its bundle.
  const run_id = `mbp_${REEPROV_PROJECT_ID}_${bundle_id.slice("mbpe_".length)}`;
  console.log(`${case_id}: ${verdict.verdict}, ${run_id}`);
  return [case_id, run_id];
}

const runs = Object.fromEntries(await Promise.all(cases.map(runCase)));
writeFileSync(options.out, `${JSON.stringify(runs, null, 2)}\n`);
