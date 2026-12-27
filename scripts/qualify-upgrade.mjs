#!/usr/bin/env node
/**
 * Upgrade qualification: a store that an earlier release wrote, opened by this one.
 *
 *   UPGRADE_FROM=<built checkout of the earlier release> node scripts/qualify-upgrade.mjs
 *
 * The earlier release records and gates the reference project. It is stopped and
 * this release starts on the same store: the build of this checkout or, with
 * REEPROV_INSTALLED, the installed package. Then the backup is restored, which
 * is the documented way back, and the earlier release starts on it again.
 *
 * UPGRADE_DATABASE_URL uses PostgreSQL, and needs pg_dump and psql of its major
 * version. The database is emptied to restore the backup. UPGRADE_EVIDENCE
 * writes the results to that file.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { StudioServer, cleanEnv, packTypescriptSdk, root } from "./lib/studio-server.mjs";

if (!process.env.UPGRADE_FROM) throw new Error("UPGRADE_FROM is the directory of the earlier release.");
const databaseUrl = process.env.UPGRADE_DATABASE_URL;
const stamp = `${Date.now().toString(36)}${process.pid}`;
const project = `upgrade-${stamp}`;
const work = await mkdtemp(join(tmpdir(), "reeprov-upgrade-"));
const app = join(work, "app");
const store = join(work, "store");
const common = { accessKey: `owner-${stamp}`, store, databaseUrl };
const before = new StudioServer({ ...common, checkout: resolve(process.env.UPGRADE_FROM) });
const after = new StudioServer(common);
const steps = [];
const exec = promisify(execFile);
const step = async (name, run) => {
  await run();
  steps.push(name);
  console.log(`ok   ${name}`);
};
const node = async (args, env) => (await exec("node", args, { cwd: app, env: cleanEnv(env) })).stdout.trim();
const json = async (file) => JSON.parse(await readFile(join(app, file), "utf8"));

const paths = [];
/** Everything that has to read the same after the upgrade. */
const readAll = async (server) => Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await server.ok("GET", path)])));

const FIRST_AGENT = `
import { ReeprovClient } from "@reeprov/client";
const client = new ReeprovClient({ workflowId: "first", failOpen: false });
const { run_id } = await client.startRun({ summary: "from the first beta" });
await client.modelCallCompleted({ run_id, model: "scripted", provider: "none", prompt: "p", response: { a: 1 }, input_tokens: 1, output_tokens: 1 });
await client.toolCallCompleted({ run_id, tool_name: "lookup", arguments: { id: 1 }, output: { found: true }, permission_class: "read_only" });
await client.completeRun({ run_id, summary: "done", output: { ok: true } });
console.log(run_id);
`;

/** 0.1.0-beta.1, the only published release. It has no scoped keys, datasets or gate, and its SDK comes from npm. */
async function fromFirstBeta() {
  await mkdir(app);
  await writeFile(join(app, "agent.mjs"), FIRST_AGENT);
  await exec("npm", ["install", "--silent", "--no-audit", "--no-fund", "@reeprov/client@0.1.0-beta.1"], { cwd: app });
  let key, recorded;
  const ids = [];
  const agent = (server) => node(["agent.mjs"], { REEPROV_ENABLED: "true", REEPROV_URL: server.url, REEPROV_INGEST_KEY: key, REEPROV_PROJECT_ID: project, REEPROV_PROJECT_NAME: project });
  /** What a run says. How it is wrapped has changed since. */
  const facts = async (server) => Promise.all(ids.map(async (id) => {
    const { runRecord, traceEvents, toolCalls } = await server.ok("GET", `/api/runs/${id}`);
    const { boundaries } = await server.ok("GET", `/api/runs/${id}/canonical`);
    return {
      run: [runRecord.run_id, runRecord.project_id, runRecord.status, runRecord.summary, runRecord.started_at],
      events: traceEvents.map((e) => [e.event_id, e.event_type, e.timestamp]), tools: toolCalls.map((t) => [t.tool_name, t.status]),
      calls: boundaries.map((b) => [b.boundary_id, b.boundary_type, b.name, b.input, b.output]),
    };
  }));

  await step("the first beta records runs through its published SDK", async () => {
    await before.start();
    key = (await before.ok("POST", "/api/projects", { id: project, name: project })).rawIngestKey;
    ids.push(await agent(before), await agent(before));
    recorded = await facts(before);
    assert.ok(recorded.every((r) => r.events.length >= 4 && r.run[2] === "completed"), JSON.stringify(recorded));
    await before.kill();
  });
  await backup();
  await step("this release reads the same runs, calls and events", async () => {
    await after.start();
    assert.deepEqual(await facts(after), recorded);
  });
  await step("the published SDK and its old key go on recording", async () => {
    const id = await agent(after);
    assert.equal((await after.ok("GET", `/api/runs/${id}`)).runRecord.status, "completed");
  });
  await step("the project can be exported, deleted and imported", async () => {
    const archive = await after.ok("GET", `/api/projects/${project}/export`);
    await after.ok("DELETE", `/api/projects/${project}?confirmation=${project}`);
    await after.ok("POST", "/api/project-imports", archive);
    assert.deepEqual(await facts(after), recorded);
    await after.kill();
  });
  await step("the way back: the backup is restored and the first beta reads it", async () => {
    await restore();
    await before.start();
    assert.deepEqual(await facts(before), recorded);
  });
}

const backup = () => step("a backup is made as documented", async () => {
  if (databaseUrl) await exec("pg_dump", ["--no-owner", "--file", join(work, "reeprov.sql"), databaseUrl]);
  else await cp(store, join(work, "backup"), { recursive: true });
});
async function restore() {
  if (databaseUrl) {
    await exec("psql", ["-qv", "ON_ERROR_STOP=1", databaseUrl, "-c", "SET client_min_messages = error; DROP SCHEMA public CASCADE; CREATE SCHEMA public"]);
    await exec("psql", ["-qv", "ON_ERROR_STOP=1", databaseUrl, "-f", join(work, "reeprov.sql")]);
  } else {
    await rm(store, { recursive: true });
    await cp(join(work, "backup"), store, { recursive: true });
  }
}

async function main() {
  const { version } = JSON.parse(await readFile(join(resolve(process.env.UPGRADE_FROM), "package.json"), "utf8"));
  if (version === "0.1.0-beta.1") return fromFirstBeta();
  await cp(join(root, "examples/release-gate"), app, { recursive: true });
  await exec("npm", ["install", "--silent", "--no-audit", "--no-fund", await packTypescriptSdk(join(work, "sdk"))], { cwd: app });
  let env, baseline, runs, recorded;

  await step("the earlier release records, approves and refuses", async () => {
    await before.start();
    const owner = { REEPROV_URL: before.url, REEPROV_ACCESS_KEY: common.accessKey, REEPROV_PROJECT_ID: project };
    await node(["setup.mjs"], owner);
    env = Object.fromEntries((await readFile(join(app, "keys.env"), "utf8")).trim().split("\n").map((l) => l.split("=")));
    for (const version of ["approved", "regressed"]) {
      await node(["run-cases.mjs", "--config", `config/${version}.json`, "--dataset", "refund-cases@1", "--out", `runs-${version}.json`], { ...owner, REEPROV_ACCESS_KEY: undefined, ...env });
    }
    baseline = await node(["setup.mjs", "--baseline", "runs-approved.json"], owner);
    runs = await json("runs-regressed.json");
    const { gateResult } = await before.ok("POST", "/api/regressions/gate", { baseline_id: baseline, case_runs: Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id })), candidate_ref: "before" });
    assert.equal(gateResult.status, "FAIL");
    paths.push(...Object.values(runs).map((id) => `/api/runs/${id}/canonical?content=inline`), `/api/baselines?project_id=${project}`, "/api/evals/suites?id=refund-checks&version=1", "/api/evals/datasets?id=refund-cases&version=1");
    recorded = await readAll(before);
    await before.kill();
  });

  await backup();

  await step("this release reads all of it unchanged", async () => {
    await after.start();
    assert.deepEqual(await readAll(after), recorded);
  });

  await step("the old keys still work, and the old baseline still refuses the same candidate", async () => {
    const { body } = await after.api("POST", "/api/regressions/gate", { baseline_id: baseline, case_runs: Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id })), candidate_ref: "after" }, env.REEPROV_GATE_KEY);
    assert.deepEqual([body.exit_code, body.gateResult?.status], [1, "FAIL"]);
    await node(["run-cases.mjs", "--config", "config/fixed.json", "--dataset", "refund-cases@1"], { REEPROV_URL: after.url, REEPROV_PROJECT_ID: project, ...env });
  });

  await step("a project recorded by the earlier release can be exported, deleted and imported", async () => {
    const graded = await readAll(after); // with the grades of the decision above
    const archive = await after.ok("GET", `/api/projects/${project}/export`);
    await after.ok("DELETE", `/api/projects/${project}?confirmation=${project}`);
    await after.ok("POST", "/api/project-imports", archive);
    assert.deepEqual(await readAll(after), graded);
    await after.kill();
  });

  await step("the way back: the backup is restored and the earlier release reads it", async () => {
    await restore();
    await before.start();
    assert.deepEqual(await readAll(before), recorded);
  });
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await Promise.all([before.kill(), after.kill()]);
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const from = (await exec("git", ["-C", process.env.UPGRADE_FROM, "rev-parse", "HEAD"]).catch(() => ({ stdout: "unknown" }))).stdout.trim();
if (process.env.UPGRADE_EVIDENCE) await writeFile(process.env.UPGRADE_EVIDENCE, `${JSON.stringify({ result: failure ? "fail" : "pass", from, store: databaseUrl ? "postgres" : "file", finished_at: new Date().toISOString(), steps }, null, 2)}\n`);
console.log(`Upgrade qualification from ${from.slice(0, 7)}: ${failure ? "fail" : "pass"} (${steps.length} steps, ${databaseUrl ? "postgres" : "file"} store)`);
if (failure) process.exitCode = 1;
