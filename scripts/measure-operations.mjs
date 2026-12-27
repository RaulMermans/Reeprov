#!/usr/bin/env node
/**
 * Measures what an operator has to know, on this machine: ingestion, agents at
 * the same time, long runs, large payloads, gate latency, storage growth,
 * export and import. It sets no targets. It fails only when evidence is lost.
 *
 * Needs `npm run build`, or REEPROV_INSTALLED. PERF_DATABASE_URL uses
 * PostgreSQL and adds a second server on the same database. PERF_EVIDENCE
 * writes the numbers to that file.
 */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import console from "node:console";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { callOf, newProject, startOf, unique } from "./lib/evidence-client.mjs";
import { StudioServer } from "./lib/studio-server.mjs";

const databaseUrl = process.env.PERF_DATABASE_URL;
const accessKey = unique("perf-access-key");
const work = await mkdtemp(join(tmpdir(), "reeprov-perf-"));
const serverIn = (name) => new StudioServer({ accessKey, store: join(work, name), databaseUrl });
const [server, second, target] = ["a", "b", "import"].map(serverIn);
const report = {};
const exec = promisify(execFile);

const round = (n) => Math.round(n * 10) / 10;
const timed = async (run) => {
  const began = performance.now();
  const value = await run();
  return { ms: performance.now() - began, value };
};
const spread = (times) => {
  const sorted = [...times].sort((a, b) => a - b);
  return { p50_ms: round(sorted[Math.floor(sorted.length / 2)]), p95_ms: round(sorted[Math.floor(sorted.length * 0.95)]), max_ms: round(sorted.at(-1)) };
};
async function measure(name, run) {
  const { ms, value } = await timed(run);
  report[name] = value;
  console.log(`${name} (${round(ms / 1000)} s): ${JSON.stringify(value)}`);
}
/** Resident memory of the server process now and at its highest, in MB. Linux only. */
async function memory(of) {
  const pids = [of.process.pid];
  for (let i = 0; i < pids.length; i++) pids.push(...(await readFile(`/proc/${pids[i]}/task/${pids[i]}/children`, "utf8").catch(() => "")).split(" ").filter(Boolean).map(Number));
  const texts = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/status`, "utf8").catch(() => "")));
  const most = (field) => Math.max(0, ...texts.map((t) => Number(new RegExp(`${field}:\\s+(\\d+)`).exec(t)?.[1] ?? 0)));
  return { now: Math.round(most("VmRSS") / 1024), highest: Math.round(most("VmHWM") / 1024) };
}
async function storedBytes() {
  if (databaseUrl) {
    const { default: postgres } = await import("postgres");
    const sql = postgres(databaseUrl, { max: 1 });
    const rows = await sql`select pg_database_size(current_database())::bigint as size`;
    await sql.end();
    return Number(rows[0].size);
  }
  return Number((await exec("du", ["-sk", join(work, "a")])).stdout.split("\t")[0]) * 1024;
}
const good = (answer, what) => {
  assert.ok(answer.status < 300, `${what}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`);
  return answer.body;
};

/** One agent run over HTTP as the SDK sends it: start, one request for each call, completion. */
async function agentRun(on, project, calls, latencies, output = { decision: "refund" }) {
  const run = unique("run");
  const post = async (path, body) => {
    const { ms, value } = await timed(() => on.api("POST", path, body, project.ingestKey));
    latencies?.push(ms);
    good(value, path);
  };
  await post("/api/runs/start", startOf(run, project.id));
  for (let i = 0; i < calls; i++) await post("/api/traces/boundaries", { boundaries: [callOf(run, `call-${i}`, { row: i, note: "x".repeat(500) })] });
  await post("/api/runs/complete", { run_id: run, summary: "done", output });
  return run;
}
/** `agents` agents at the same time, each with its own runs. Checks that nothing was lost. */
async function load(project, agents, runsEach, calls, servers) {
  const latencies = [];
  const ids = [];
  const { ms } = await timed(() => Promise.all(Array.from({ length: agents }, async (_, i) => {
    for (let r = 0; r < runsEach; r++) ids.push(await agentRun(servers[i % servers.length], project, calls, latencies));
  })));
  for (const id of ids.filter((_, i) => i % Math.ceil(ids.length / 10) === 0)) {
    const stored = await servers.at(-1).ok("GET", `/api/runs/${id}/canonical`);
    assert.equal(stored.boundaries.length, calls, "calls were lost");
  }
  return { runs: ids.length, requests_per_second: Math.round(latencies.length / (ms / 1000)), ...spread(latencies), ids };
}
const withoutIds = ({ ids: _ids, ...rest }) => rest;

async function main() {
  await server.start();
  const project = await newProject(server, "perf");
  const suite = unique("suite");
  const definition = { eval_definition_id: "decision", name: "Decision", version: 1, family: "task_success", target_scope: "RUN", grader_type: "deterministic", severity: "fail", evidence_requirements: ["final_outcome"], grader_config: { type: "EXACT_MATCH", field: "evidence.final_outcome.payload.decision", expected: "refund" } };
  await server.ok("POST", "/api/evals/suites", { suite_id: suite, name: "Perf", version: 1, project_id: project.id, pass_policy: { mode: "ALL_REQUIRED_PASS" }, definitions: [definition] });

  const before = await storedBytes();
  await measure("agents_1", async () => withoutIds(await load(project, 1, 10, 10, [server])));
  await measure("agents_10", async () => withoutIds(await load(project, 10, 5, 10, [server])));
  let runs;
  await measure("agents_50", async () => {
    const result = await load(project, 50, 4, 10, [server]);
    runs = result.ids;
    return withoutIds(result);
  });
  await measure("storage_growth", async () => ({ kilobytes_per_run_of_10_calls: round((await storedBytes() - before) / 1024 / 260) }));
  if (databaseUrl) {
    await second.start();
    await measure("agents_50_on_two_servers", async () => withoutIds(await load(project, 50, 4, 10, [server, second])));
  }

  await measure("one_long_run", async () => {
    const run = unique("long");
    good(await server.api("POST", "/api/runs/start", startOf(run, project.id), project.ingestKey));
    const result = {};
    let sent = 0;
    for (const upTo of [100, 1000, 3000]) {
      // In requests of 50 up to 20 calls before the mark, and then one by one, as an agent sends them.
      for (; sent < upTo - 20; sent += 50) {
        const size = Math.min(50, upTo - 20 - sent);
        good(await server.api("POST", "/api/traces/boundaries", { boundaries: Array.from({ length: size }, (_, i) => callOf(run, `c${sent + i}`, { row: sent + i, note: "x".repeat(500) })) }, project.ingestKey));
        if (size < 50) { sent += size; break; }
      }
      const times = [];
      for (; sent < upTo; sent++) times.push((await timed(async () => good(await server.api("POST", "/api/traces/boundaries", { boundaries: [callOf(run, `c${sent}`, { row: sent })] }, project.ingestKey)))).ms);
      result[`one_more_call_at_${upTo}`] = spread(times).p50_ms;
    }
    const { ms, value } = await timed(() => server.ok("GET", `/api/runs/${run}/canonical`));
    assert.equal(value.boundaries.length, 3000);
    return { ...result, read_ms: round(ms) };
  });

  await measure("large_payloads", async () => {
    const result = {};
    for (const megabytes of [1, 10, 25]) {
      const run = unique("large");
      good(await server.api("POST", "/api/runs/start", startOf(run, project.id), project.ingestKey));
      const text = "evidence ".repeat(Math.floor((megabytes * 1e6) / 9));
      const { ms } = await timed(async () => good(await server.api("POST", "/api/traces/boundaries", { boundaries: [callOf(run, "c", { text })] }, project.ingestKey)));
      result[`write_${megabytes}_mb_ms`] = Math.round(ms);
    }
    const tooLarge = await server.api("POST", "/api/traces/boundaries", JSON.stringify({ boundaries: ["x".repeat(33 * 1024 * 1024)] }), project.ingestKey).then((a) => a.status, () => "connection closed");
    assert.notEqual(tooLarge, 200);
    return { ...result, a_request_of_33_mib: tooLarge, server_memory_mb: await memory(server) };
  });

  await measure("release_gate", async () => {
    const result = {};
    for (const size of [1, 20, 100]) {
      const dataset = { dataset_id: unique("cases"), dataset_version: 1 };
      const cases = Array.from({ length: size }, (_, i) => ({ case_id: `case-${i}`, name: `case ${i}`, input: { i } }));
      await server.ok("POST", "/api/evals/datasets", { dataset_id: dataset.dataset_id, project_id: project.id, name: "Cases", cases });
      const pairs = (from) => cases.map(({ case_id }, i) => ({ case_id, run_id: runs[from + i] }));
      const { baseline } = await server.ok("POST", "/api/baselines", { project_id: project.id, eval_suite_id: suite, eval_suite_version: 1, ...dataset, case_runs: pairs(0), approval_reason: "perf" });
      const times = [];
      for (let i = 0; i < 5; i++) {
        const { ms, value } = await timed(() => server.ok("POST", "/api/regressions/gate", { baseline_id: baseline.baseline_id, ...dataset, case_runs: pairs(100) }));
        assert.equal(value.status, "PASS", JSON.stringify(value).slice(0, 500));
        times.push(ms);
      }
      result[`${size}_cases`] = spread(times);
    }
    return result;
  });

  await measure("lists", async () => {
    const times = async (path) => spread(await Promise.all([1, 2, 3, 4, 5].map(async () => (await timed(() => server.ok("GET", path))).ms)));
    return { runs_stored: databaseUrl ? 464 : 264, runs_page: await times(`/api/runs?projectId=${project.id}&limit=50`), one_run: await times(`/api/runs/${runs[0]}/reliability`) };
  });

  await measure("export_and_import", async () => {
    const exported = await timed(async () => {
      const response = await globalThis.fetch(`${server.url}/api/projects/${project.id}/export`, { headers: { "x-reeprov-key": accessKey } });
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    });
    const result = { archive_mb: round(exported.value.length / 1e6), export_ms: Math.round(exported.ms), server_memory_mb: await memory(server) };
    if (databaseUrl) await server.ok("DELETE", `/api/projects/${project.id}?confirmation=${project.id}`);
    await target.start();
    const idle = await memory(target);
    const imported = await timed(() => globalThis.fetch(`${target.url}/api/project-imports`, { method: "POST", headers: { "x-reeprov-key": accessKey, "content-type": "application/json" }, body: exported.value }));
    assert.ok(imported.value.status < 300, await imported.value.text());
    return { ...result, import_ms: Math.round(imported.ms), importing_server_memory_mb: { idle: idle.now, highest: (await memory(target)).highest } };
  });
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await Promise.all([server, second, target].map((s) => s.kill()));
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
if (process.env.PERF_EVIDENCE) {
  const machine = { platform: `${process.platform} ${arch()}`, processors: cpus().length, processor: cpus()[0]?.model, memory_gb: Math.round(totalmem() / 2 ** 30), node: process.version };
  await writeFile(process.env.PERF_EVIDENCE, `${JSON.stringify({ result: failure ? "fail" : "pass", store: databaseUrl ? "postgres" : "file", finished_at: new Date().toISOString(), machine, ...report, ...(failure ? { error: String(failure.message).slice(0, 1000) } : {}) }, null, 2)}\n`);
}
if (failure) process.exitCode = 1;
