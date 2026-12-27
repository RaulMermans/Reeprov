#!/usr/bin/env node
/**
 * Crash campaign: real servers, killed between two chosen writes.
 *
 * Each case starts from evidence that a healthy server acknowledged. A server
 * with REEPROV_FAULT_POINT then gets one request and kills itself at that point.
 * A restarted server must have everything that was acknowledged, and all or
 * nothing of the request that got no answer; the client repeats that request.
 *
 * Needs `npm run build`. CRASH_DATABASE_URL selects PostgreSQL, otherwise files.
 * CRASH_EVIDENCE names a file for the results.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { callOf, eventOf, large, newProject, recordRun, signedReplay, startOf, storedEvidence, unique } from "./lib/evidence-client.mjs";
import { StudioServer, cleanEnv, root } from "./lib/studio-server.mjs";

const exec = promisify(execFile);
const databaseUrl = process.env.CRASH_DATABASE_URL;
const backend = databaseUrl ? "postgres" : "files";
const accessKey = unique("crash-access");
const work = await mkdtemp(join(tmpdir(), "reeprov-crash-"));
const seedStore = join(work, "seed");
// Database mode writes nothing here. A case then starts from an empty directory.
await mkdir(seedStore);
const servers = new Set();
const results = [];

async function serverOn(store, env) {
  const studio = new StudioServer({ accessKey, store, databaseUrl, verbose: Boolean(process.env.CRASH_VERBOSE) });
  servers.add(studio);
  await studio.start(env);
  return studio;
}

/** `storage verify` and `storage gc` of the shipped CLI, on the store of a stopped server. */
async function storage(store, action) {
  const env = cleanEnv({ REEPROV_STORE_DIR: store, REEPROV_HOME: store, ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}) });
  const run = await exec(process.execPath, [join(root, "bin/reeprov.mjs"), "storage", action], { cwd: work, env }).catch((error) => error);
  return JSON.parse(run.stdout);
}

// ── What each case sends ────────────────────────────────────────────────────

/** A client repeats the same bytes, so the body is made once. */
const ingest = (path, body) => ({ send: (studio, seed) => studio.api("POST", path, seed.sent ??= JSON.stringify(body(seed)), seed.project.ingestKey) });
const REQUESTS = {
  start: { ...ingest("/api/runs/start", (s) => startOf(s.fresh, s.project.id)), run: "fresh", has: (e) => e !== null },
  events: { ...ingest("/api/traces/events", (s) => ({ events: [eventOf(s.open, "new-event")] })), run: "open", has: (e) => e.events.includes("new-event") },
  "calls with a large payload": {
    ...ingest("/api/traces/boundaries", (s) => ({ boundaries: [callOf(s.open, "new-1", large(s.open)), callOf(s.open, "new-2")] })), run: "open",
    has: (e) => { assert.equal(e.boundaries.includes("new-1"), e.boundaries.includes("new-2"), "half of a request was stored"); return e.boundaries.includes("new-1"); },
  },
  checkpoint: {
    send: (studio, s) => studio.api("POST", `/api/runs/${s.open}/checkpoints`, {
      kind: "register", checkpoint_id: "new-checkpoint", step_id: "s", step_index: 0, position: "AFTER_STEP", resume_step_index: 1, boundary_cursor: 1,
      state: { a: 1 }, adapter: { adapter_id: "a", adapter_version: "1" },
    }, s.project.ingestKey), run: "open", has: (e) => e.checkpoints.includes("new-checkpoint"),
  },
  completion: { ...ingest("/api/runs/complete", (s) => ({ run_id: s.open, summary: "done", output: { answer: 1 } })), run: "open", has: (e) => e.status === "completed" },
  failure: { ...ingest("/api/runs/fail", (s) => ({ run_id: s.open, error_summary: "broke" })), run: "open", has: (e) => e.status === "failed" },
  "signed replay result": {
    send: (studio, s) => studio.api("POST", `/api/runs/${s.finished}/replays`, s.replay, s.project.runnerCredential), run: "finished",
    has: (e, s) => { const has = e.replays.includes(s.replay.replay.replay_id); if (has) assert.equal(e.trust[s.replay.replay.replay_id].attribution.status, "SIGNED"); return has; },
  },
  "project deletion": {
    send: (studio, s) => studio.api("DELETE", `/api/projects/${s.project.id}?confirmation=${s.project.id}`), run: "finished", deletes: true, has: (e) => e === null,
  },
  "project import": { send: (studio, s) => studio.api("POST", "/api/project-imports", s.archive), run: "finished", arrives: true, has: (e) => e !== null },
};

/** The point, the request, whether the change must be there after the crash, and the answer to the repeated request. */
const CASES = [
  ["run.before_create", "start", false, 201],
  ["tx.after_commit", "start", true, 200],
  ["events.after_validation", "events", false, 200],
  ["tx.before_commit", "events", false, 200],
  ["tx.after_commit", "events", true, 200],
  ["tx.after_payload", "calls with a large payload", false, 200],
  ["tx.after_run_record", "calls with a large payload", false, 200],
  ["tx.before_commit", "calls with a large payload", false, 200],
  ["tx.after_commit", "calls with a large payload", true, 200],
  ["checkpoint.before_store", "checkpoint", false, 201],
  ["tx.after_commit", "checkpoint", true, 200],
  ["tx.before_commit", "completion", false, 200],
  ["tx.after_commit", "completion", true, 200],
  ["tx.after_commit", "failure", true, 200],
  ["result.before_store", "signed replay result", false, 201],
  ["tx.before_commit", "signed replay result", false, 201],
  ["tx.after_commit", "signed replay result", true, 200],
  ["project.deleting", "project deletion", false, 200],
  ["project.deleting:2", "project deletion", false, 200],
  ["tx.after_commit", "project deletion", true, 404],
  ["tx.after_run_record", "project import", false, 201],
  ["import.after_runs", "project import", false, 201],
  ["tx.before_commit", "project import", false, 201],
  ["tx.after_commit", "project import", true, 200],
  ...(databaseUrl ? [] : [
    ["journal.applying", "calls with a large payload", true, 200],
    ["journal.applying", "completion", true, 200],
    ["journal.applying", "project deletion", true, 404],
    ["journal.applying", "project import", true, 200, "journal.recovering"],
    // Killed while applying, and again while the next server recovers.
    ["journal.applying", "signed replay result", true, 200, "journal.recovering"],
  ]),
];

/** What a healthy server acknowledged before the crash. */
async function seedCase(studio, request) {
  const project = await newProject(studio);
  const finished = await recordRun(studio, project);
  const open = unique("open");
  const send = async (path, body) => {
    const res = await studio.api("POST", path, body, project.ingestKey);
    assert.ok(res.status < 300, `${path}: ${res.status} ${JSON.stringify(res.body)}`);
  };
  await send("/api/runs/start", startOf(open, project.id));
  await send("/api/traces/events", { events: [eventOf(open, "old-event")] });
  await send("/api/traces/boundaries", { boundaries: [callOf(open, "old-call", large("shared"))] });
  const replay = await signedReplay(studio, project, finished);
  const seed = { project, finished, open, fresh: unique("fresh"), replay };
  seed.before = { finished: await storedEvidence(studio, finished), open: await storedEvidence(studio, open) };
  if (REQUESTS[request]?.arrives) {
    // The archive of a project that this store no longer has.
    seed.archive = (await studio.api("GET", `/api/projects/${project.id}/export`)).body;
    assert.equal((await studio.api("DELETE", `/api/projects/${project.id}?confirmation=${project.id}`)).status, 200);
  }
  return seed;
}

function assertKept(before, after, what) {
  assert.ok(after, `${what}: the run is gone`);
  for (const kind of ["events", "boundaries", "checkpoints", "replays"]) {
    for (const id of before[kind]) assert.ok(after[kind].includes(id), `${what}: acknowledged ${kind} ${id} is lost`);
    assert.equal(new Set(after[kind]).size, after[kind].length, `${what}: duplicate ${kind}`);
  }
}

async function crashCase([point, name, durable, retryStatus, recoveryPoint], seed, index) {
  const request = REQUESTS[name];
  const store = join(work, `case-${index}`);
  await cp(seedStore, store, { recursive: true });
  const target = seed[request.run];

  const victim = await serverOn(store, { REEPROV_FAULT_POINT: point });
  const answer = await request.send(victim, seed).catch(() => null);
  assert.equal(answer, null, `the server answered ${JSON.stringify(answer)?.slice(0, 200)}`);
  await victim.stopped();
  if (recoveryPoint) {
    const second = await serverOn(store, { REEPROV_FAULT_POINT: recoveryPoint });
    await second.api("GET", `/api/runs/${target}/canonical`).catch(() => null);
    await second.stopped();
  }

  const studio = await serverOn(store);
  const after = await storedEvidence(studio, target);
  assert.equal(request.has(after, seed), durable, `expected the change to be ${durable ? "there" : "absent"}`);
  const others = (request.deletes && durable) || (request.arrives && !durable) ? [] : ["finished", "open"];
  for (const run of others) assertKept(seed.before[run], await storedEvidence(studio, seed[run]), run);
  if (request.deletes && durable) assert.equal(await storedEvidence(studio, seed.open), null, "half of a project was deleted");
  if (request.arrives && !durable) assert.equal(await storedEvidence(studio, seed.open), null, "half of a project was imported");

  const retry = await request.send(studio, seed);
  assert.equal(retry.status, retryStatus, `retry: ${retry.status} ${JSON.stringify(retry.body).slice(0, 300)}`);
  const final = await storedEvidence(studio, target);
  assert.ok(request.has(final, seed), "the repeated request is not stored");
  if (!request.deletes) for (const run of ["finished", "open"]) assertKept(seed.before[run], await storedEvidence(studio, seed[run]), run);
  else assert.equal(await storedEvidence(studio, seed.open), null);
  await studio.kill();
  if (!databaseUrl) {
    const [checked, garbage] = [await storage(store, "verify"), await storage(store, "gc")];
    assert.deepEqual([checked.problems, garbage.unreferenced_payloads], [[], []]);
  }
  results.push({ fault_point: recoveryPoint ? `${point}, then ${recoveryPoint}` : point, request: name, backend, acknowledged: false, state_after_restart: durable ? "whole change stored" : "nothing stored", data_loss: "none", retry: `HTTP ${retry.status}` });
}

/** Many clients at once, and a kill at an arbitrary moment instead of a chosen one. */
async function killUnderLoad(wanted, seed, index) {
  const store = join(work, `load-${index}`);
  await cp(seedStore, store, { recursive: true });
  const first = await serverOn(store);
  const acknowledged = { events: [], boundaries: [] };
  let stop = false;
  const clients = Array.from({ length: 6 }, async (_, client) => {
    for (let i = 0; !stop; i++) {
      const id = `load-${client}-${i}`;
      const isEvent = i % 2 === 0;
      const res = await (isEvent
        ? first.api("POST", "/api/traces/events", { events: [eventOf(seed.open, id)] }, seed.project.ingestKey)
        : first.api("POST", "/api/traces/boundaries", { boundaries: [callOf(seed.open, id, i % 3 ? { i } : large(id))] }, seed.project.ingestKey)
      ).catch(() => null);
      if (res === null) return;
      if (res.status === 200) acknowledged[isEvent ? "events" : "boundaries"].push(id);
    }
  });
  const count = () => acknowledged.events.length + acknowledged.boundaries.length;
  for (let i = 0; count() < wanted && i < 1500; i++) await sleep(10);
  const atKill = count();
  await first.kill();
  stop = true;
  await Promise.all(clients);
  assert.ok(atKill >= wanted, `only ${atKill} requests were acknowledged`);
  const studio = await serverOn(store);
  const after = await storedEvidence(studio, seed.open);
  assertKept({ ...seed.before.open, events: acknowledged.events, boundaries: acknowledged.boundaries }, after, "load");
  assert.equal(after.status, "running");
  await studio.kill();
  results.push({ fault_point: `SIGKILL after ${wanted} acknowledgements`, request: "6 concurrent writers to one run", backend, acknowledged: `${count()} requests`, state_after_restart: "every acknowledged record stored", data_loss: "none", retry: "not repeated" });
}

let failure;
try {
  const seeder = await serverOn(seedStore);
  const loads = [5, 40, 120];
  const seeds = await Promise.all([...CASES, ...loads].map((c) => seedCase(seeder, c[1])));
  await seeder.kill();
  const queue = [
    ...CASES.map((c, i) => [`${c[0]} during ${c[1]}`, () => crashCase(c, seeds[i], i)]),
    ...loads.map((n, i) => [`kill under load after ${n} acknowledgements`, () => killUnderLoad(n, seeds[CASES.length + i], i)]),
  ];
  const failures = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      await run().then(() => console.log(`ok   ${name}`), (error) => { failures.push(name); console.error(`FAIL ${name}: ${error.message}`); });
    }
  }));
  if (databaseUrl) assert.deepEqual((await storage(join(work, "none"), "verify")).problems.filter((p) => seeds.some((s) => [s.open, s.finished].includes(p.run_id))), []);
  if (failures.length) throw new Error(`${failures.length} failed: ${failures.join("; ")}`);
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await Promise.all([...servers].map((s) => s.kill()));
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
if (process.env.CRASH_EVIDENCE) {
  await mkdir(dirname(process.env.CRASH_EVIDENCE), { recursive: true });
  await writeFile(process.env.CRASH_EVIDENCE, `${JSON.stringify({ result: failure ? "fail" : "pass", backend, finished_at: new Date().toISOString(), node: process.version, cases: results }, null, 2)}\n`);
}
console.log(`crash campaign on ${backend}: ${failure ? "fail" : `pass (${results.length} cases)`}`);
process.exitCode = failure ? 1 : 0;
