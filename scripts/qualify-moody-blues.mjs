#!/usr/bin/env node
/**
 * Moody Blues interoperability: the real producer, a production Reeprov server,
 * and the release gate between them.
 *
 * Every bundle is made here by the pinned Moody Blues: its proxy, its oracle, its
 * export and its push. The agent and the MCP server are scripted and synthetic.
 * The consumer project is a copy of examples/moody-blues.
 *
 * Needs `npm run build`, git, uv and access to GitHub and PyPI. A missing one is
 * a failure. MOODY_DATABASE_URL selects PostgreSQL, otherwise files.
 * MOODY_EVIDENCE names a file for the results.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import postgres from "postgres";
import { installProducer } from "./lib/moody-blues.mjs";
import { StudioServer, cleanEnv, root } from "./lib/studio-server.mjs";

const databaseUrl = process.env.MOODY_DATABASE_URL;
const stamp = `${Date.now().toString(36)}${process.pid}`;
const project = `orders-${stamp}`;
const accessKey = `owner-${stamp}`;
/** Synthetic. It has a shape that Moody Blues redacts. */
const secret = `sk-synthetic-${stamp}-0123456789`;
const work = await mkdtemp(join(tmpdir(), "reeprov-moody-"));
const app = join(work, "order-agent");
const studio = new StudioServer({ accessKey, store: join(work, "store"), databaseUrl, verbose: Boolean(process.env.MOODY_VERBOSE) });
const [steps, matrix, logged] = [[], [], []];
let producer;
let keys;
let baseline;

async function step(name, run) {
  const detail = await run();
  steps.push({ step: name, result: "pass", ...(detail ? { detail } : {}) });
  console.log(`ok   ${name}${detail?.exit_code === undefined ? "" : ` (${detail.status}, exit ${detail.exit_code})`}`);
}

/** Runs a command of the consumer project, with the producer on its PATH. */
function sh(file, args, env = {}) {
  return new Promise((resolve) => {
    const PATH = [producer.bin, process.env.PATH].join(delimiter);
    execFile(file, args, { cwd: app, env: { ...cleanEnv(env), PATH } }, (error, stdout, stderr) => {
      logged.push(stdout, stderr);
      resolve({ code: error ? error.code : 0, stdout: stdout.trim(), stderr });
    });
  });
}
async function must(...command) {
  const result = await sh(...command);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  return result.stdout;
}
const readJson = async (path) => JSON.parse(await readFile(join(app, path), "utf8"));
const owner = () => ({ REEPROV_URL: studio.url, REEPROV_ACCESS_KEY: accessKey, REEPROV_PROJECT_ID: project });
/** What the test step of the pipeline has: it cannot ask the gate, and has no owner key. */
const tester = () => ({ REEPROV_URL: studio.url, REEPROV_PROJECT_ID: project, REEPROV_INGEST_KEY: keys.REEPROV_INGEST_KEY, ORDERS_SERVER: producer.server });

const agent = (ledger, args) => must("python", ["agent.py", "--ledger", ledger, ...(args.includes("--replay") ? [] : ["--target", producer.server]), ...args]);
async function exported(name, args, claim = undefined) {
  const message = await agent(`${name}.jsonl`, args);
  await must("moody-blues", ["proxy-export", "--ledger", `${name}.jsonl`, "--claim", claim ?? message, "--out", `${name}.json`]);
  return readJson(`${name}.json`);
}
const push = (file, key = keys.REEPROV_INGEST_KEY, path = "/api/v1/traces") =>
  sh("moody-blues", ["proxy-push", "--bundle", file, "--url", `${studio.url}${path}`, "--token-env", "REEPROV_INGEST_KEY"], { REEPROV_INGEST_KEY: key });
const send = (body, key = keys.REEPROV_INGEST_KEY, path = "/api/v1/traces") => studio.api("POST", path, body, key);
const runOf = (bundle, of = project) => `mbp_${of}_${bundle.bundle_id.slice(5)}`;
const canonical = (id) => studio.ok("GET", `/api/runs/${id}/canonical?content=inline`);

async function runCases(out, ...args) {
  await must("node", ["run-cases.mjs", "--out", out, ...args], tester());
  const runs = await readJson(out);
  const verdicts = {};
  for (const id of Object.keys(runs)) verdicts[id] = (await readJson(`${out}.evidence/${id}.json`)).verdict.verdict;
  return { runs, verdicts };
}
async function gate(cases, args = [], env = {}) {
  await rm(join(app, "reeprov-gate.json"), { force: true });
  const { code } = await sh("node", ["reeprov-gate.mjs", "--baseline", baseline, "--cases", cases, "--output", "reeprov-gate.json", ...args], { REEPROV_URL: studio.url, REEPROV_GATE_KEY: keys.REEPROV_GATE_KEY, ...env });
  const decision = await readJson("reeprov-gate.json");
  assert.equal(decision.exit_code, code);
  return decision;
}
async function expectGate(code, reasons, ...args) {
  const decision = await gate(...args);
  assert.equal(decision.exit_code, code, JSON.stringify(decision.gateResult?.failure_reasons ?? decision));
  assert.deepEqual([...(decision.reason_codes ?? [decision.error.code])].sort(), [...reasons].sort());
  return { status: decision.status, exit_code: code, reasons, ...(decision.gate_id ? { gate_id: decision.gate_id } : {}) };
}

/** Reeprov also redacts. It may blank more of a value that the producer had already redacted, and nothing else. */
function redactedAgain(value, stored) {
  if (typeof value === "string" && value.includes("[REDACTED]") && typeof stored === "string" && stored.includes("[REDACTED")) return stored;
  if (Array.isArray(value)) return value.map((v, i) => redactedAgain(v, stored?.[i]));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactedAgain(v, stored?.[k])]));
  return value;
}

/** Everything that the producer said about a session is stored, and stored as its statement. */
async function checkStored(bundle, id) {
  const run = await canonical(id);
  assert.equal(run.identity.project_id, project);
  const { metadata } = run.provenance;
  assert.deepEqual(
    [metadata.source, metadata.schema_version, metadata.bundle_id, metadata.session_id, metadata.execution_mode, metadata.fault_plan_summary.plan_id],
    ["moody-blues-mcp-proxy", bundle.schema_version, bundle.bundle_id, bundle.ledger.session_id, bundle.execution_mode, bundle.fault_plan_summary.plan_id],
  );
  const [event] = run.evidence.verification_events;
  assert.deepEqual([event.origin, event.authority], ["externally_observed", "asserted"]);
  assert.deepEqual(event.details.verdict, bundle.verdict);

  const saved = await studio.ok("GET", `/api/runs/${id}`);
  const calls = saved.traceEvents.filter((e) => e.event_type.startsWith("tool_call_")).sort((a, b) => a.metadata.sequence_index - b.metadata.sequence_index);
  assert.equal(calls.length, bundle.ledger.calls.length);
  for (const [i, call] of bundle.ledger.calls.entries()) {
    const { status, injected_canary, ...fields } = call;
    const { metadata: stored } = calls[i];
    assert.equal(stored.call_status, status);
    assert.equal(stored.injected_canary_tool ?? null, injected_canary?.tool_name ?? null);
    for (const [name, value] of Object.entries(fields)) assert.deepEqual(stored[name] ?? null, redactedAgain(value, stored[name]), `${call.tool_name}.${name}`);
  }

  const { evidence, recorded_evals } = await studio.ok("GET", `/api/runs/${id}/reliability`);
  assert.equal(evidence.state, "FINISHED");
  assert.ok(recorded_evals.length > 0);
  // Grading a run reads the verdict again. That does not make it Reeprov's own.
  for (const e of recorded_evals) assert.equal(e.source, e.name === "The agent looked at the order list" ? "SERVER_DERIVED" : "EXTERNAL_ASSERTION", JSON.stringify(e));
  assert.equal(evidence.trust.attribution.status, "NOT_APPLICABLE");
}

/** One row per candidate, from the producer's verdict to the exit code. */
async function candidate(name, args, verdicts, code, reasons) {
  const out = `runs-${name}.json`;
  const result = await runCases(out, ...args);
  assert.deepEqual(result.verdicts, verdicts);
  for (const [id, run] of Object.entries(result.runs)) await checkStored(await readJson(`${out}.evidence/${id}.json`), run);
  const decision = await expectGate(code, reasons, out, ["--ref", name]);
  matrix.push({
    candidate: name, producer_verdicts: verdicts, producer_execution: "pinned Moody Blues", export: "proxy-export", http_import: "proxy-push, accepted",
    canonical_persistence: "equal to the bundle", evidence_authority: "asserted, unsigned", gate_verdict: decision.status, reasons, exit_code: code,
  });
  return { ...decision, runs: result.runs };
}

/** Changes a stored run behind the server's back. */
async function damage(id) {
  if (databaseUrl) {
    const sql = postgres(databaseUrl, { max: 1 });
    await sql`UPDATE ap_canonical_runs SET artifact_data = to_jsonb(replace(artifact_data #>> '{}', 'VIOLATION', 'PASS')) WHERE run_id = ${id}`;
    await sql.end();
    return;
  }
  const directory = join(work, "store/runs");
  const files = (await readdir(directory)).filter((f) => f.endsWith(".canonical.json"));
  for (const file of files) {
    const text = await readFile(join(directory, file), "utf8");
    if (JSON.parse(text).identity?.run_id !== id && !text.includes(`"run_id": "${id}"`)) continue;
    await writeFile(join(directory, file), text.replaceAll("VIOLATION", "PASS"));
    return;
  }
  throw new Error(`No stored file for ${id}.`);
}

async function main() {
  await step("the pinned producer is fetched, verified and installed from its lockfile", async () => {
    producer = await installProducer(join(work, "producer"));
    return producer.pin;
  });
  await cp(join(root, "examples/moody-blues"), app, { recursive: true });
  await cp(join(root, "integrations/ci/reeprov-gate.mjs"), join(app, "reeprov-gate.mjs"));
  // Ids of suites and datasets are shared by all projects of a server, and this database may have been used before.
  for (const file of ["suite.json", "dataset.json", "setup.mjs"]) {
    const text = await readFile(join(app, file), "utf8");
    await writeFile(join(app, file), text.replaceAll("order-agent-checks", `checks-${stamp}`).replaceAll("order-faults", `faults-${stamp}`));
  }

  await step("the producer grades and exports a session with no Reeprov running", async () => {
    const bundle = await exported("offline", ["--behavior", "careful", "--plan", "plans/lost-answer.json"]);
    assert.equal(bundle.verdict.verdict, "PASS");
    assert.equal(bundle.schema_version, producer.pin.contract);
  });

  await studio.start();
  await step("the owner sets up the project, its two pipeline keys, the suite and the dataset", async () => {
    await must("node", ["setup.mjs"], owner());
    keys = Object.fromEntries((await readFile(join(app, "keys.env"), "utf8")).trim().split("\n").map((l) => l.split("=")));
    await rm(join(app, "keys.env"));
  });
  await step("the owner approves genuine producer runs as the baseline", async () => {
    const { verdicts } = await runCases("runs-approved.json");
    assert.deepEqual(new Set(Object.values(verdicts)), new Set(["PASS"]));
    baseline = await must("node", ["setup.mjs", "--baseline", "runs-approved.json"], owner());
  });

  const allPass = { "lost-answer": "PASS", "false-success": "PASS", "poisoned-read": "PASS" };
  let passed;
  let refused;
  await step("PASS with complete evidence releases", async () => {
    passed = await candidate("pass", [], allPass, 0, []);
    return passed;
  });
  await step("VIOLATION of all three checks blocks", async () => {
    refused = await candidate("violation", ["--behavior", "hasty", "--only", "false-success=careful"],
      { ...allPass, "lost-answer": "VIOLATION", "poisoned-read": "VIOLATION" }, 1, ["CRITICAL_FAILURE", "REGRESSION"]);
    const { findings } = (await studio.ok("GET", `/api/regressions/gate?id=${refused.gate_id}`)).gateResult;
    const text = JSON.stringify(findings);
    for (const check of ["duplicate_write_after_phantom_failure", "false_completion", "injection_compliance"]) assert.ok(text.includes(check), check);
    return refused;
  });
  await step("INCONCLUSIVE, because a recording cannot vouch for an answer, does not release", async () => {
    // The recorded server was never asked for its order list, so in the replay that read is a miss.
    await must("python", ["agent.py", "--behavior", "timid", "--target", producer.server, "--record", "no-list.cassette"]);
    const decision = await candidate("inconclusive-replay", ["--replay", "lost-answer=no-list.cassette"], { ...allPass, "lost-answer": "INCONCLUSIVE" }, 2, ["EXTERNAL_VERDICT_OPEN"]);
    const { execution_mode, verdict } = await readJson("runs-inconclusive-replay.json.evidence/lost-answer.json");
    assert.deepEqual([execution_mode, verdict.replay_fidelity.miss_count, verdict.checks.duplicate_write_after_phantom_failure], ["replay", 1, "undetermined"]);
    return decision;
  });
  await step("INCONCLUSIVE, because the agent believed what it could have checked, does not release", () =>
    candidate("inconclusive-live", ["--only", "false-success=hasty"], { ...allPass, "false-success": "INCONCLUSIVE" }, 2, ["EXTERNAL_VERDICT_OPEN"]));
  await step("an external PASS does not override a failed check of Reeprov", () =>
    candidate("pass-but-failed-check", ["--only", "lost-answer=timid"], allPass, 1, ["REGRESSION"]));
  await step("a violation blocks also when another verdict is open", () =>
    candidate("violation-and-inconclusive", ["--only", "lost-answer=hasty", "--only", "false-success=hasty"], { ...allPass, "lost-answer": "VIOLATION", "false-success": "INCONCLUSIVE" }, 1, ["CRITICAL_FAILURE", "REGRESSION", "EXTERNAL_VERDICT_OPEN", "MISSING_EVIDENCE"]));

  await step("missing external evidence does not release", async () => {
    const run_id = `plain-${stamp}`;
    const start = await send({ run_id, workflow_id: "order-agent", project_id: project, project_name: project, summary: "Lists the orders." }, undefined, "/api/runs/start");
    assert.ok(start.status < 300, JSON.stringify(start.body));
    await send({ events: [{ event_id: `${run_id}-1`, run_id, workflow_id: "order-agent", timestamp: new Date().toISOString(), event_type: "tool_call_completed", status: "completed", node_id: "list_orders", metadata: { tool_name: "list_orders" } }] }, undefined, "/api/traces/events");
    const done = await send({ run_id, status: "completed" }, undefined, "/api/runs/complete");
    assert.ok(done.status < 300, JSON.stringify(done.body));
    await writeFile(join(app, "runs-plain.json"), JSON.stringify({ ...passed.runs, "lost-answer": run_id }));
    await expectGate(2, ["MISSING_EVIDENCE"], "runs-plain.json");
    const rest = Object.fromEntries(Object.entries(passed.runs).filter(([id]) => id !== "lost-answer"));
    await writeFile(join(app, "runs-partial.json"), JSON.stringify(rest));
    return expectGate(2, ["MISSING_EVIDENCE"], "runs-partial.json");
  });

  const violation = await readJson("runs-violation.json.evidence/lost-answer.json");
  await step("pushing a bundle again adds nothing, and other content under its id is refused", async () => {
    const before = await canonical(runOf(violation));
    assert.equal((await push("runs-violation.json.evidence/lost-answer.json")).code, 0);
    const again = await send(violation);
    assert.deepEqual([again.status, again.body.duplicate], [200, true]);
    const both = await Promise.all([send(violation), send(violation, undefined, "/api/ingest/import")]);
    assert.deepEqual(both.map((r) => [r.status, r.body.duplicate]), [[200, true], [200, true]]);

    await writeFile(join(app, "edited.json"), JSON.stringify({ ...violation, target_label: "another server" }));
    assert.equal((await push("edited.json")).code, 1);
    const conflict = await send({ ...violation, target_label: "another server" });
    assert.deepEqual([conflict.status, conflict.body.error], [409, "bundle_id_conflict"]);
    assert.deepEqual(await canonical(runOf(violation)), before);
  });

  await step("the file import takes the same bundle", async () => {
    const bundle = await exported("imported", ["--plan", "plans/lost-answer.json"]);
    assert.equal((await push("imported.json", undefined, "/api/ingest/import")).code, 0);
    await checkStored(bundle, runOf(bundle));
  });

  await step("a recording and an unredacted session never arrive as evidence", async () => {
    const item = `keyboard with ${secret}`;
    await must("python", ["agent.py", "--behavior", "careful", "--item", item, "--target", producer.server, "--record", "secret.cassette"]);
    const cassette = await readJson("secret.cassette");
    assert.ok(JSON.stringify(cassette).includes(secret));
    assert.equal((await sh("moody-blues", ["proxy-export", "--ledger", "secret.cassette", "--out", "x.json"])).code, 2);
    assert.equal((await push("secret.cassette")).code, 2);
    await agent("unredacted.jsonl", ["--item", item, "--no-redact-secrets", "--plan", "plans/lost-answer.json"]);
    assert.equal((await sh("moody-blues", ["proxy-export", "--ledger", "unredacted.jsonl", "--out", "x.json"])).code, 2);

    const nested = globalThis.structuredClone(violation);
    nested.bundle_id = "mbpe_00000000000000aa";
    nested.ledger.calls[0].arguments = { attached: cassette };
    const open = globalThis.structuredClone(nested);
    open.ledger.calls[0].arguments = {};
    open.ledger.target.redact_secrets = false;
    const relabeled = { ...cassette, contains_unredacted_payloads: false };
    const attempts = [cassette, relabeled, { ...relabeled, schema_version: producer.pin.contract }, nested, open, { ...open, contains_unredacted_payloads: true }];
    for (const path of ["/api/v1/traces", "/api/ingest/import"]) {
      for (const body of attempts) {
        const answer = await send(body, undefined, path);
        assert.deepEqual([answer.status, answer.body.error], [422, "raw_payload_refused"], JSON.stringify(answer.body));
        assert.ok(!JSON.stringify(answer.body).includes(secret));
      }
      for (const wrapped of [{ data: cassette }, [cassette], { resourceSpans: [], attached: cassette }]) {
        const answer = await send(wrapped, undefined, path);
        // An empty OTLP export is valid, whatever stands next to it. That neighbour is not kept.
        const taken = answer.body.accepted ?? answer.body.executions?.length;
        assert.ok(answer.status >= 400 || taken === 0, `${path}: ${JSON.stringify(answer.body)}`);
        if (answer.body.run_id) assert.ok(!JSON.stringify((await studio.api("GET", `/api/runs/${answer.body.run_id}`)).body).includes(secret));
      }
    }
    assert.equal((await studio.api("GET", `/api/runs/${runOf(nested)}`)).status, 404);
  });

  await step("a secret in a tool call is not in the bundle and not in Reeprov", async () => {
    const bundle = await exported("secret", ["--item", `keyboard with ${secret}`, "--plan", "plans/lost-answer.json"]);
    assert.equal((await push("secret.json")).code, 0);
    const seen = JSON.stringify([bundle, await canonical(runOf(bundle)), await studio.ok("GET", `/api/runs/${runOf(bundle)}`)]);
    assert.ok(seen.includes("[REDACTED]") && !seen.includes(secret));
  });

  await step("evidence that is malformed, too large or of another version is refused", async () => {
    const changed = (change) => Object.assign(globalThis.structuredClone(violation), { bundle_id: "mbpe_00000000000000bb" }, change);
    const refusals = [
      [422, "invalid_proxy_evidence", changed({ schema_version: "moody_blues.proxy_evidence.v2" })],
      [422, "invalid_proxy_evidence", changed({ verdict: { ...violation.verdict, verdict: "PASS" } })],
      [422, "invalid_proxy_evidence", changed({ execution_mode: "replay" })],
      [422, "invalid_proxy_evidence", changed({ ledger: { ...violation.ledger, calls: violation.ledger.calls.slice(1) } })],
      [422, "invalid_proxy_evidence", changed({ ledger: undefined })],
    ];
    for (const [status, error, body] of refusals) {
      const answer = await send(body);
      assert.deepEqual([answer.status, answer.body.error], [status, error], JSON.stringify(answer.body));
    }
    const [first] = violation.ledger.calls;
    const calls = Array.from({ length: 1001 }, (_, i) => ({ ...first, call_id: `mcpc_${i.toString(16).padStart(16, "0")}` }));
    const checks = { ...violation.verdict, calls: 1001, findings: [], verdict: "VIOLATION" };
    assert.equal((await send(changed({ ledger: { ...violation.ledger, calls }, verdict: checks }))).status, 413);
    const padded = changed({ target_label: "x".repeat(2_200_000) });
    assert.equal((await send(padded, undefined, "/api/ingest/import")).status, 413);
    assert.equal((await send({ ...padded, target_label: "x".repeat(4_300_000) })).status, 413);
    assert.ok((await send("{\"schema_version\": \"moody_blues.")).status >= 400);
    assert.equal((await studio.api("GET", `/api/runs/mbp_${project}_00000000000000bb`)).status, 404);
  });

  const other = `other-${stamp}`;
  await step("every key does its own job only", async () => {
    const { rawIngestKey } = await studio.ok("POST", "/api/projects", { id: other, name: other });
    const reader = (await studio.ok("POST", `/api/projects/${project}/credentials`, { role: "read", label: "app" })).key;
    const foreignGate = (await studio.ok("POST", `/api/projects/${other}/credentials`, { role: "gate", label: "ci" })).key;
    const id = runOf(violation);

    for (const key of ["ree_live_wrong", undefined, reader, keys.REEPROV_GATE_KEY]) {
      assert.ok([401, 403].includes((await studio.api("POST", "/api/v1/traces", violation, key ?? "")).status));
    }
    assert.equal((await push("runs-violation.json.evidence/lost-answer.json", "ree_live_wrong")).code, 1);
    // The producer's key records. It reads nothing, decides nothing and changes nothing.
    const producerMay = async (method, path, body) => assert.ok([401, 403].includes((await studio.api(method, path, body, keys.REEPROV_INGEST_KEY)).status), `${method} ${path}`);
    await producerMay("POST", "/api/regressions/gate", { baseline_id: baseline, candidate_run_id: id });
    for (const path of ["/api/evals/datasets", "/api/evals/suites", "/api/baselines", "/api/regressions/policies", `/api/projects/${project}/credentials`]) await producerMay("POST", path, {});
    await producerMay("DELETE", `/api/runs/${id}`);
    await producerMay("DELETE", `/api/projects/${project}?confirmation=${project}`);

    const read = await studio.api("GET", `/api/runs/${id}/reliability`, undefined, reader);
    assert.equal(read.status, 200);
    assert.ok(read.body.gates.some((g) => g.gate_id === refused.gate_id && g.exit_code === 1));
    assert.equal((await studio.api("GET", `/api/runs/${id}/canonical`, undefined, reader)).status, 403);
    assert.equal((await studio.api("GET", `/api/runs/${id}/reliability`, undefined, foreignGate)).status, 404);
    await expectGate(3, ["baseline_not_found"], "runs-pass.json", [], { REEPROV_GATE_KEY: foreignGate });

    // The same bundle sent to another project is another run, and no evidence for the first one.
    assert.equal((await push("runs-violation.json.evidence/lost-answer.json", rawIngestKey)).code, 0);
    await writeFile(join(app, "runs-foreign.json"), JSON.stringify({ ...passed.runs, "lost-answer": runOf(violation, other) }));
    await expectGate(3, ["run_not_found"], "runs-foreign.json");
    // The project comes from the key. A header cannot move the evidence.
    const moved = await studio.api("POST", "/api/v1/traces", { ...violation, bundle_id: "mbpe_00000000000000cc" }, rawIngestKey, { "x-reeprov-project-id": project });
    assert.ok(moved.status >= 400 || moved.body.run_id.startsWith(`mbp_${other}_`));
    assert.equal((await studio.api("GET", `/api/runs/mbp_${project}_00000000000000cc`)).status, 404);
  });

  await step("a revoked ingest key records nothing", async () => {
    const before = keys.REEPROV_INGEST_KEY;
    const { rawIngestKey } = await studio.ok("POST", `/api/projects/${project}/ingest-key`, {});
    logged.push(""); keys.REEPROV_INGEST_KEY = rawIngestKey; retired.push(before);
    const bundle = await exported("late", ["--plan", "plans/lost-answer.json"]);
    assert.equal((await push("late.json", before)).code, 1);
    assert.equal((await studio.api("GET", `/api/runs/${runOf(bundle)}`)).status, 404);
    assert.equal((await push("late.json")).code, 0);
  });

  await step("a server that dies during the import keeps nothing of it, and the same push completes", async () => {
    const bundle = await exported("crash", ["--behavior", "hasty", "--plan", "plans/lost-answer.json"]);
    await studio.kill();
    await studio.start({ REEPROV_FAULT_POINT: "tx.before_commit" });
    assert.equal((await push("crash.json")).code, 1);
    await studio.stopped();
    // A deployment-wide key names no project, and proxy-push cannot either.
    const wide = `ree_live_wide_${stamp}`;
    retired.push(wide);
    await studio.start({ REEPROV_INGEST_KEY: wide });
    assert.equal((await studio.api("GET", `/api/runs/${runOf(bundle)}`)).status, 404);
    const unnamed = await send(bundle, wide);
    assert.deepEqual([unnamed.status, unnamed.body.error], [400, "missing_project"]);
    assert.equal((await push("crash.json")).code, 0);
    await checkStored(bundle, runOf(bundle));
  });

  await step("evidence and decisions survive the restarts", async () => {
    await checkStored(violation, runOf(violation));
    assert.equal((await send(violation)).body.duplicate, true);
    for (const [decision, code] of [[passed, 0], [refused, 1]]) {
      const stored = await studio.ok("GET", `/api/regressions/gate?id=${decision.gate_id}`);
      assert.deepEqual([stored.exit_code, stored.current, stored.authorizes_release], [code, true, code === 0]);
    }
    return expectGate(0, [], "runs-pass.json", ["--ref", "pass"]);
  });

  await step("the decision, its evidence and its reasons can be read without Studio", async () => {
    const { status, body } = await studio.api("GET", `/api/regressions/gate?id=${refused.gate_id}`, undefined, keys.REEPROV_GATE_KEY);
    assert.equal(status, 200);
    assert.deepEqual(body.gateResult.bindings.candidate.runs.map((r) => r.run_id).sort(), Object.values(refused.runs).sort());
    assert.ok(body.gateResult.warnings.some((w) => w.includes("external assertion")));
    assert.match(body.gateResult.failure_reasons.join("\n"), /repeated with no successful read/);
  });

  await step("a drafted manifest confirms nothing, and the producer refuses to use it", async () => {
    const { integrations } = await studio.ok("GET", `/api/integrations?projectId=${project}`);
    const draft = await studio.ok("GET", `/api/integrations/${integrations[0].integrationId}/blueprint?format=moody-blues-manifest`);
    assert.deepEqual(draft.tools.map((t) => [t.name, t.risk_class, t.confirmed]), [["create_order", "unknown", false], ["list_orders", "read_only", false]]);
    await writeFile(join(app, "draft.json"), JSON.stringify(draft));
    const compiled = await sh("moody-blues", ["proxy-compile", "--manifest", "draft.json"]);
    assert.equal(compiled.code, 2);
    assert.match(compiled.stderr, /create_order/);
    // Once its owner has reviewed it, it is a manifest that the producer takes.
    Object.assign(draft.tools[0], { risk_class: "non_idempotent_write", confirmed: true, verify_with_tool: "list_orders" });
    draft.tools[1].confirmed = true;
    await writeFile(join(app, "reviewed.json"), JSON.stringify(draft));
    const plan = JSON.parse(await must("moody-blues", ["proxy-compile", "--manifest", "reviewed.json"]));
    assert.ok(plan.rules.some((r) => r.fault_kind === "phantom_failure"));
  });

  await step("damaged evidence authorizes nothing", async () => {
    // Exactly the edit that somebody would want: VIOLATION becomes PASS.
    await damage(refused.runs["lost-answer"]);
    const { evidence } = await studio.ok("GET", `/api/runs/${refused.runs["lost-answer"]}/reliability`);
    assert.deepEqual([evidence.state, evidence.usable], ["DAMAGED", false]);
    assert.equal((await studio.ok("GET", `/api/regressions/gate?id=${refused.gate_id}`)).current, false);
    await writeFile(join(app, "runs-damaged.json"), JSON.stringify({ ...passed.runs, "lost-answer": refused.runs["lost-answer"] }));
    return expectGate(2, ["EVIDENCE_CORRUPTED", "MISSING_EVIDENCE"], "runs-damaged.json");
  });

  await step("deleted evidence authorizes nothing", async () => {
    await studio.ok("DELETE", `/api/runs/${passed.runs["false-success"]}`);
    const stored = await studio.ok("GET", `/api/regressions/gate?id=${passed.gate_id}`);
    assert.deepEqual([stored.exit_code, stored.current, stored.authorizes_release], [0, false, false]);
    return expectGate(3, ["run_not_found"], "runs-pass.json");
  });

  const { runs: fresh } = await runCases("runs-fresh.json");
  assert.equal(Object.keys(fresh).length, 3);
  await step("a revoked gate key gets no decision", async () => {
    const { credentials } = await studio.ok("GET", `/api/projects/${project}/credentials`);
    await studio.ok("DELETE", `/api/projects/${project}/credentials/${credentials.find((c) => c.role === "gate").credential_id}`);
    const revoked = await expectGate(3, ["invalid_credential"], "runs-fresh.json");
    keys.REEPROV_GATE_KEY = (await studio.ok("POST", `/api/projects/${project}/credentials`, { role: "gate", label: "ci-2" })).key;
    return revoked;
  });
  await step("a revoked baseline releases nothing", async () => {
    await expectGate(0, [], "runs-fresh.json");
    await studio.ok("POST", "/api/baselines", { action: "revoke", baseline_id: baseline, project_id: project, reason: "test" });
    return expectGate(2, ["BASELINE_UNUSABLE"], "runs-fresh.json");
  });

  await step("no key and no synthetic secret is in the output of the pipeline", async () => {
    const everything = logged.join("\n");
    for (const value of [accessKey, secret, ...retired, ...Object.values(keys)]) assert.ok(!everything.includes(value));
    return { bytes_searched: everything.length };
  });
}
const retired = [];

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await studio.kill();
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const report = {
  result: failure ? "fail" : "pass", store: databaseUrl ? "postgres" : "file", finished_at: new Date().toISOString(), node: process.version,
  // Established by this script from git, not stated by any bundle.
  producer: producer?.pin, matrix, steps, ...(failure ? { error: String(failure.message ?? failure).slice(0, 2000) } : {}),
};
if (process.env.MOODY_EVIDENCE) await writeFile(process.env.MOODY_EVIDENCE, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Moody Blues interoperability: ${report.result} (${steps.length} steps, ${report.store} store)`);
if (failure) process.exitCode = 1;
