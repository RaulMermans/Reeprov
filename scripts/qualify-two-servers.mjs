#!/usr/bin/env node
/**
 * Two production servers with separate directories on one PostgreSQL database.
 *
 * Every scenario acts through one server and looks through the other. Needs
 * `npm run build` and TWO_SERVERS_DATABASE_URL. TWO_SERVERS_EVIDENCE names a
 * file for the results.
 */
import assert from "node:assert/strict";
import console from "node:console";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { callOf, eventOf, large, newProject, recordRun, signedReplay, startOf, storedEvidence, unique } from "./lib/evidence-client.mjs";
import { StudioServer } from "./lib/studio-server.mjs";

const databaseUrl = process.env.TWO_SERVERS_DATABASE_URL;
if (!databaseUrl) throw new Error("TWO_SERVERS_DATABASE_URL is required.");
const accessKey = unique("two-access");
const work = await mkdtemp(join(tmpdir(), "reeprov-two-"));
const serverIn = (name) => new StudioServer({ accessKey, store: join(work, name), databaseUrl, verbose: Boolean(process.env.TWO_SERVERS_VERBOSE) });
const [a, b] = [serverIn("a"), serverIn("b")];
const both = [a, b];
const results = [];
const failures = [];

async function scenario(name, onA, onB, run) {
  try {
    const outcome = await run();
    results.push({ scenario: name, server_a: onA, server_b: onB, durable_outcome: outcome, result: "pass" });
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    results.push({ scenario: name, server_a: onA, server_b: onB, durable_outcome: String(error.message).slice(0, 300), result: "fail" });
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

const statuses = (answers) => answers.map((r) => r.status).sort();
const openRun = async (project, name = "open") => {
  const run = unique(name);
  assert.equal((await a.api("POST", "/api/runs/start", startOf(run, project.id), project.ingestKey)).status, 201);
  return run;
};
const events = (server, project, list) => server.api("POST", "/api/traces/events", { events: list }, project.ingestKey);
const calls = (server, project, list) => server.api("POST", "/api/traces/boundaries", { boundaries: list }, project.ingestKey);

async function independentScenarios(project) {
  await Promise.all([
    scenario("concurrent ingestion into one run", "30 requests", "30 requests", async () => {
      const run = await openRun(project);
      const answers = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 4 < 2
        ? events(both[i % 2], project, [eventOf(run, `e${i}`)])
        : calls(both[i % 2], project, [callOf(run, `c${i}`, i % 3 ? { i } : large(`${run}${i}`))]))));
      assert.deepEqual([...new Set(statuses(answers))], [200], JSON.stringify(answers.find((r) => r.status !== 200)));
      const stored = await storedEvidence(b, run);
      assert.equal(stored.events.filter((e) => /^e\d+$/.test(e)).length, 30);
      assert.equal(new Set(stored.boundaries).size, 30);
      const { boundaries } = await a.ok("GET", `/api/runs/${run}/canonical?content=inline`);
      assert.deepEqual(boundaries.map((c) => c.sequence_index).sort((x, y) => x - y), Array.from({ length: 30 }, (_, i) => i));
      assert.ok(boundaries.every((c) => c.output.content !== undefined), "a payload is missing");
      return "60 records, one unbroken sequence, every payload readable from either server";
    }),
    scenario("the same start sent to both", "start", "the same start", async () => {
      const run = unique("same");
      const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => both[i % 2].api("POST", "/api/runs/start", startOf(run, project.id), project.ingestKey)));
      assert.deepEqual(statuses(answers), [200, 200, 200, 200, 200, 201]);
      return "one run; 1 created, 5 existing";
    }),
    scenario("duplicate records", "event and call", "the same event and call", async () => {
      const run = await openRun(project);
      const [event, call] = [eventOf(run, "same"), callOf(run, "same", large(run))];
      const answers = await Promise.all(both.flatMap((s) => [events(s, project, [event]), calls(s, project, [call])]));
      assert.deepEqual(statuses(answers), [200, 200, 200, 200]);
      assert.equal(answers.reduce((n, r) => n + r.body.duplicates, 0), 2);
      const stored = await storedEvidence(a, run);
      assert.deepEqual([stored.events.filter((e) => e === "same").length, stored.boundaries.length], [1, 1]);
      return "each stored once, the other answered as a duplicate";
    }),
    scenario("conflicting records under one id", "a call", "another call with its id", async () => {
      const run = await openRun(project);
      const answers = await Promise.all(both.map((s, i) => calls(s, project, [callOf(run, "same", { from: i })])));
      assert.deepEqual(statuses(answers), [200, 422]);
      const [stored] = (await a.ok("GET", `/api/runs/${run}/canonical`)).boundaries;
      assert.equal(stored.output.content.from, answers.findIndex((r) => r.status === 200));
      return "the acknowledged one is stored, the other was refused";
    }),
    scenario("concurrent checkpoint registration", "10 checkpoints", "10 checkpoints, one shared id", async () => {
      const run = await openRun(project);
      await calls(a, project, [callOf(run, "c")]);
      const register = (s, id, state) => s.api("POST", `/api/runs/${run}/checkpoints`, {
        kind: "register", checkpoint_id: id, step_id: "s", step_index: 0, position: "AFTER_STEP", resume_step_index: 1, boundary_cursor: 1, state, adapter: { adapter_id: "a", adapter_version: "1" },
      }, project.ingestKey);
      const own = await Promise.all(Array.from({ length: 18 }, (_, i) => register(both[i % 2], `k${i}`, { i })));
      assert.ok(own.every((r) => r.status === 201), JSON.stringify(own.find((r) => r.status !== 201)));
      const shared = await Promise.all(both.map((s, i) => register(s, "shared", { from: i })));
      assert.equal(shared.filter((r) => r.status === 201).length, 1, JSON.stringify(shared));
      const stored = await storedEvidence(b, run);
      assert.deepEqual([stored.checkpoints.length, new Set(stored.checkpoints).size], [19, 19]);
      return "19 checkpoints; the second state under one id was refused";
    }),
    scenario("completion against failure", "complete", "fail", async () => {
      const run = await openRun(project);
      await Promise.all([
        a.api("POST", "/api/runs/complete", { run_id: run, summary: "done", output: { ok: 1 } }, project.ingestKey),
        b.api("POST", "/api/runs/fail", { run_id: run, error_summary: "broke" }, project.ingestKey),
      ]);
      const [one, two] = [await storedEvidence(a, run), await storedEvidence(b, run)];
      assert.deepEqual(one, two);
      assert.ok(["completed", "failed"].includes(one.status));
      const summary = await b.ok("GET", `/api/runs/${run}/reliability`);
      assert.equal(summary.status, one.status);
      return "one outcome, the same on both servers";
    }),
    scenario("concurrent replay submissions", "a signed result", "the same result, and another", async () => {
      const run = await recordRun(a, project);
      const [first, second] = [await signedReplay(a, project, run), await signedReplay(b, project, run)];
      const upload = (s, body) => s.api("POST", `/api/runs/${run}/replays`, body, project.runnerCredential);
      assert.deepEqual(statuses(await Promise.all([upload(a, first), upload(b, first), upload(b, second)])), [200, 201, 201]);
      const changed = { ...first, replay: { ...first.replay, limitations: ["changed"] } };
      assert.equal((await upload(b, changed)).status, 409);
      const stored = await storedEvidence(b, run);
      assert.deepEqual([...stored.replays].sort(), [first.replay.replay_id, second.replay.replay_id].sort());
      return "each result once, signed; changed content under a stored id refused";
    }),
    scenario("one challenge for two results", "a result", "another result with its challenge", async () => {
      const run = await recordRun(b, project);
      const signed = await signedReplay(a, project, run);
      const other = await signedReplay(b, project, run);
      const { readPrivateKey, signEnvelope } = await import("../lib/core/attestation/envelope");
      // signEnvelope sets version, key and time itself.
      const claims = Object.fromEntries(Object.entries(other.attestation.envelope).filter(([name]) => !["envelope_version", "key_id", "issued_at"].includes(name)));
      other.attestation = signEnvelope({ ...claims, challenge: signed.attestation.envelope.challenge }, readPrivateKey(project.privateKey));
      const answers = await Promise.all([a, b].map((s, i) => s.api("POST", `/api/runs/${run}/replays`, [signed, other][i], project.runnerCredential)));
      assert.deepEqual(statuses(answers), [201, 422]);
      return "the challenge was used once";
    }),
    scenario("reads on the other server at once", "writes", "reads after each acknowledgement", async () => {
      const run = await openRun(project);
      for (let i = 0; i < 10; i++) {
        await calls(a, project, [callOf(run, `c${i}`, large(`${run}${i}`))]);
        assert.ok((await storedEvidence(b, run)).boundaries.includes(`c${i}`));
      }
      return "10 of 10 acknowledged writes visible";
    }),
  ]);
}

async function revocationAndDeletion() {
  const [gone, kept] = [await newProject(a, "gone"), await newProject(b, "kept")];
  const run = await recordRun(a, gone);
  const keptRun = await recordRun(b, kept);

  await scenario("credential revocation", "revokes", "uses the credential", async () => {
    const read = () => b.api("GET", `/api/runs/${run}/reliability`, undefined, gone.runnerCredential);
    assert.equal((await read()).status, 200);
    const pending = await signedReplay(b, gone, run);
    await a.ok("DELETE", `/api/projects/${gone.id}/runner-keys/${encodeURIComponent(gone.keyId)}?reason=compromised`);
    const refused = await b.api("POST", `/api/runs/${run}/replays`, pending, gone.runnerCredential);
    assert.equal(refused.status, 422);
    assert.match(refused.body.errors[0], /SIGNING_KEY_REVOKED/);
    await a.ok("DELETE", `/api/projects/${gone.id}/credentials/${gone.credentialId}`);
    assert.equal((await read()).status, 401);
    return "refused on the other server with the next request";
  });

  await scenario("a locked browser session", "locks", "uses the session", async () => {
    const opened = await globalThis.fetch(`${a.url}/api/auth/unlock`, { method: "POST", headers: { "content-type": "application/json", "x-reeprov-key": accessKey, origin: a.url }, body: JSON.stringify({ key: accessKey }) });
    const cookie = opened.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, `no session: ${opened.status}`);
    const use = () => globalThis.fetch(`${b.url}/api/runs`, { headers: { cookie } }).then((r) => r.status);
    assert.equal(await use(), 200);
    await globalThis.fetch(`${a.url}/api/auth/lock`, { method: "POST", headers: { cookie, origin: a.url } });
    assert.equal(await use(), 401);
    return "refused on the other server with the next request";
  });

  await scenario("project deletion during ingestion", "deletes the project", "writes to it", async () => {
    let stop = false;
    const refused = [];
    const writers = Array.from({ length: 4 }, async (_, w) => {
      for (let i = 0; !stop; i++) {
        const res = await calls(b, gone, [callOf(run, `late-${w}-${i}`)]);
        const started = await b.api("POST", "/api/runs/start", startOf(unique("late"), gone.id), gone.ingestKey);
        refused.push(res.status, started.status);
      }
    });
    await a.ok("DELETE", `/api/projects/${gone.id}?confirmation=${gone.id}`);
    const after = [await b.api("GET", `/api/runs/${run}/canonical`), await calls(b, gone, [callOf(run, "after")]), await b.api("GET", `/api/runs/${run}/reliability`, undefined, gone.runnerCredential)];
    stop = true;
    await Promise.all(writers);
    assert.deepEqual(after.map((r) => r.status), [404, 401, 401]);
    assert.ok(refused.every((s) => [200, 201, 401, 404, 409, 422].includes(s)), String([...new Set(refused)]));
    for (const s of both) {
      const { runs } = await s.ok("GET", `/api/runs?projectId=${gone.id}`);
      assert.deepEqual(runs, []);
      const { integrations } = await s.ok("GET", "/api/integrations");
      assert.equal(integrations.some((i) => i.projectId === gone.id), false, "the project came back");
    }
    assert.ok(await storedEvidence(a, keptRun));
    return "nothing left or recreated; keys refused at once; the other project untouched";
  });
}

async function losingOne(project) {
  await scenario("one server is killed while both write", "killed, restarted with an empty directory", "goes on", async () => {
    const run = await openRun(project);
    const acknowledged = [];
    let stop = false;
    const writers = both.flatMap((s, si) => Array.from({ length: 3 }, async (_, w) => {
      for (let i = 0; !stop; i++) {
        const id = `w${si}-${w}-${i}`;
        const res = await calls(s, project, [callOf(run, id, i % 2 ? { i } : large(id))]).catch(() => null);
        if (res === null) return;
        assert.equal(res.status, 200, JSON.stringify(res.body));
        acknowledged.push(id);
      }
    }));
    await sleep(700);
    await a.kill();
    const atKill = acknowledged.length;
    await sleep(700);
    stop = true;
    await Promise.all(writers);
    assert.ok(acknowledged.length > atKill && atKill > 0, "the surviving server did not go on");
    await rm(join(work, "a"), { recursive: true, force: true });
    await a.start();
    for (const s of both) {
      const stored = new Set((await storedEvidence(s, run)).boundaries);
      assert.deepEqual(acknowledged.filter((id) => !stored.has(id)), []);
    }
    return `${acknowledged.length} acknowledged writes, all stored; the survivor was not blocked`;
  });
}

let failure;
try {
  await scenario("both start on one database", "starts", "starts", async () => { await Promise.all(both.map((s) => s.start())); return "both ready"; });
  const project = await newProject(a, "shared");
  await Promise.all([independentScenarios(project), revocationAndDeletion()]);
  await losingOne(project);
  if (failures.length) throw new Error(`${failures.length} failed: ${failures.join("; ")}`);
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await Promise.all(both.map((s) => s.kill()));
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
if (process.env.TWO_SERVERS_EVIDENCE) {
  await mkdir(dirname(process.env.TWO_SERVERS_EVIDENCE), { recursive: true });
  await writeFile(process.env.TWO_SERVERS_EVIDENCE, `${JSON.stringify({ result: failure ? "fail" : "pass", finished_at: new Date().toISOString(), node: process.version, scenarios: results }, null, 2)}\n`);
}
console.log(`two servers on one database: ${failure ? "fail" : `pass (${results.length} scenarios)`}`);
process.exitCode = failure ? 1 : 0;
