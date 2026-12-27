#!/usr/bin/env node
/**
 * The whole lifecycle with the packages that would be released: install, record,
 * replay, resume, investigate, evaluate, gate from outside, export, restore in
 * another store, upgrade. Nothing of the checkout runs except this script.
 *
 *   node scripts/qualify-lifecycle.mjs [--packages dist/release] [--earlier <reeprov-*.tgz>]
 *
 * LIFECYCLE_DATABASE_URL records in PostgreSQL and restores in files.
 * LIFECYCLE_RESTORE_DATABASE_URL records in files and restores in PostgreSQL.
 * Without either, both stores are files, and the report says so.
 * --earlier is a server package of an earlier release, for the upgrade step.
 * LIFECYCLE_EVIDENCE writes the results to that file.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { StudioServer, cleanEnv, npm, python, root, venvPython } from "./lib/studio-server.mjs";

const { values: options } = parseArgs({ options: { packages: { type: "string", default: join(root, "dist/release") }, earlier: { type: "string" } } });
const packages = resolve(options.packages);
const databases = [process.env.LIFECYCLE_DATABASE_URL, process.env.LIFECYCLE_RESTORE_DATABASE_URL];
assert.ok(!databases.every(Boolean), "Name one database: the other store is files.");
const kind = (url) => (url ? "postgres" : "files");
const stamp = `${Date.now().toString(36)}${process.pid}`;
const accessKey = `owner-key-for-one-qualification-${stamp}`;
const work = await mkdtemp(join(tmpdir(), "reeprov-lifecycle-"));
const at = (...path) => join(work, ...path);
const installed = at("server");
const studio = new StudioServer({ accessKey, store: at("store"), databaseUrl: databases[0], installed, verbose: Boolean(process.env.LIFECYCLE_VERBOSE) });
const restored = new StudioServer({ accessKey, store: at("store-restored"), databaseUrl: databases[1], installed });
const upgraded = [];
const steps = [];
const skipped = [];
const versions = { python: "" };
const manifest = JSON.parse(await readFile(join(packages, "manifest.json"), "utf8"));

async function step(name, run) {
  const began = Date.now();
  const detail = await run();
  steps.push({ step: name, result: "pass", seconds: Math.round((Date.now() - began) / 100) / 10, ...(detail ? { detail } : {}) });
  console.log(`ok   ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
}

const sh = ([file, ...first], args, { cwd = work, env = {} } = {}) => new Promise((done) => {
  execFile(file, [...first, ...args], { cwd, env: cleanEnv(env), maxBuffer: 1e8, shell: file.endsWith(".cmd") }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout: stdout.trim(), stderr }));
});
async function must(program, args, settings) {
  const result = await sh(program, args, settings);
  assert.equal(result.code, 0, `${args.join(" ")}\n${result.stderr || result.stdout}`);
  return result.stdout;
}
const node = [process.execPath];
/** The installed command, as its npm entry starts it, from the agent's directory. */
const reeprov = (args, env = {}) => must([process.execPath, join(installed, "node_modules/reeprov/bin/reeprov.mjs")], args, { cwd: at("agent"), env: { REEPROV_HOME: at("command-home"), ...env } });
const owner = (server = studio) => ({ REEPROV_URL: server.url, REEPROV_ACCESS_KEY: accessKey });
const issue = async (project, role, server = studio, more = []) => JSON.parse(await reeprov(["credentials", "issue", "--project", project, "--role", role, "--label", role, ...more], owner(server))).key;
const install = async (directory, file) => {
  await mkdir(directory, { recursive: true });
  await must(npm, ["install", "--silent", "--no-audit", "--no-fund", file], { cwd: directory });
};

const FIX = [
  { mutation_id: "impact", mutation_type: "state_patch", target_identifier: "/config/triage_policy/consider_customer_impact", description: "Consider customer impact", mutated_value: true },
  { mutation_id: "version", mutation_type: "state_patch", target_identifier: "/config/triage_policy/version", description: "Policy version v2", mutated_value: "v2" },
];
const FIXED = JSON.stringify({ consider_customer_impact: true, version: "v2" });
const PYTHON_AGENT = `
import sys
from reeprov_client import ReeprovClient
client = ReeprovClient(workflow_id="python", fail_open=False)
run_id = client.start_run(summary="from the wheel")
client.capture_boundary(run_id, {"boundaryType": "tool_call", "name": "lookup", "input": {"id": 1}, "output": {"ok": True}})
if "fail" in sys.argv: client.fail_run(run_id=run_id, error_summary="the tool broke")
else: client.complete_run(run_id=run_id, summary="done", output={"ok": True})
print(run_id)
`;

/** The incident agent in its own process. Its dependencies are the packed SDK only. */
async function runAgent(server, ingestKey, project, env = {}) {
  const { code, stdout, stderr } = await sh(node, ["run-live.mjs"], { cwd: at("agent"), env: { TRIAGE_METRIC_SAMPLES: "400", REEPROV_ENABLED: "true", REEPROV_URL: server.url, REEPROV_INGEST_KEY: ingestKey, REEPROV_PROJECT_ID: project, ...env } });
  return code === 0 ? { code, ...JSON.parse(stdout.split("\n").at(-1)) } : { code, stderr };
}
const sideEffects = async () => (await Promise.all(["pages.jsonl", "tickets.jsonl"].map((f) => readFile(at("agent/outbox", f), "utf8").catch(() => "")))).map((t) => t.split("\n").filter(Boolean).length);

/** The two cases of the dataset: the same incident, with little and with much evidence. */
const CASES = { "few-samples": "40", "many-samples": "400" };
async function candidate(server, ingestKey, project, policy, file) {
  const runs = {};
  for (const [name, samples] of Object.entries(CASES)) runs[name] = (await runAgent(server, ingestKey, project, { TRIAGE_METRIC_SAMPLES: samples, ...(policy ? { TRIAGE_POLICY: policy } : {}) })).run_id;
  await writeFile(at("agent", file), JSON.stringify(runs));
  return Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id }));
}

/** The script that a pipeline downloads, in a process that knows the gate key and nothing else. */
async function pipeline(server, gateKey, baseline, runs, ref) {
  const { code, stdout } = await sh([process.execPath, join(installed, "node_modules/reeprov/integrations/ci/reeprov-gate.mjs")], ["--url", server.url, "--baseline", baseline, "--cases", runs, "--ref", ref, "--json"], { cwd: at("agent"), env: { REEPROV_GATE_KEY: gateKey } });
  const { status, gate_id, reason_codes } = JSON.parse(stdout);
  return { code, status, gate_id, reason_codes };
}

async function main() {
  const project = `lifecycle-${stamp}`;
  const suite = `triage-${stamp}`;
  const example = join(installed, "node_modules/reeprov/examples/external-agents/incident-triage");
  const artifact = (pattern) => join(packages, manifest.artifacts.find((a) => pattern.test(a.file)).file);
  const read = (id, server = studio) => server.ok("GET", `/api/runs/${id}/canonical`);
  let ingestKey, runnerKey, gateKey, readKey, good, wrong, crashed, replay, fork, baseline, refusal, acceptance, observed;

  await step("1 install the packages, whose checksums match, into empty directories", async () => {
    for (const { file, sha256 } of manifest.artifacts) assert.equal(createHash("sha256").update(await readFile(join(packages, file))).digest("hex"), sha256, file);
    await mkdir(at("agent-python"));
    await Promise.all([
      install(installed, artifact(/^reeprov-\d/)),
      install(at("sdk"), artifact(/^reeprov-client-/)),
      must([python], ["-m", "venv", "venv"], { cwd: at("agent-python") }).then(() =>
        must([venvPython(at("agent-python/venv"))], ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", artifact(/\.whl$/)])),
    ]);
    await cp(example, at("agent"), { recursive: true });
    await cp(at("sdk/node_modules"), at("agent/node_modules"), { recursive: true });
    versions.python = await must([venvPython(at("agent-python/venv"))], ["-c", "import platform; print(platform.python_version())"]);
    assert.match(await reeprov(["--version"]), new RegExp(manifest.version.replaceAll(".", "\\.")));
  });

  await step("2 start the production server", async () => {
    await studio.start();
    assert.equal((await studio.ok("GET", "/api/contracts")).api.server_version, manifest.version);
    assert.equal((await studio.api("GET", "/api/runs", undefined, null)).status, 401);
  });

  await step("3 create a project, its scoped credentials and a signing key", async () => {
    ingestKey = (await studio.ok("POST", "/api/projects", { id: project, name: "Lifecycle" })).rawIngestKey;
    [runnerKey, gateKey, readKey] = [await issue(project, "runner"), await issue(project, "gate"), await issue(project, "read")];
    await reeprov(["runner-key", "create", "--out", "runner.pem"]);
    await writeFile(at("agent/runner.pub"), JSON.parse(await reeprov(["runner-key", "show", "--key", "runner.pem"])).public_key);
    await reeprov(["runner-key", "register", "--project", project, "--name", "laptop", "--public-key", "runner.pub"], owner());
  });

  await step("4 connect agents outside: TypeScript, Python, and one that only sends telemetry", async () => {
    good = await runAgent(studio, ingestKey, project, { TRIAGE_POLICY: FIXED });
    assert.equal(good.output?.severity, "SEV1", good.stderr);
    await writeFile(at("agent-python/agent.py"), PYTHON_AGENT);
    const env = { REEPROV_URL: studio.url, REEPROV_INGEST_KEY: ingestKey, REEPROV_PROJECT_ID: project };
    const agent = (...args) => must([venvPython(at("agent-python/venv"))], ["agent.py", ...args], { cwd: at("agent-python"), env });
    const [completed, failed] = [await agent(), await agent("fail")];
    assert.equal((await read(completed)).execution.status.toLowerCase(), "completed");
    assert.equal((await read(failed)).execution.status.toLowerCase(), "failed");
    const now = BigInt(Date.now()) * 1_000_000n;
    const span = { traceId: createHash("md5").update(stamp).digest("hex"), spanId: "00f067aa0ba902b7", name: "agent", kind: 1, startTimeUnixNano: String(now), endTimeUnixNano: String(now + 5_000_000n), status: { code: 1 } };
    const { status, body } = await studio.api("POST", "/v1/traces", { resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: "otel" }, spans: [span] }] }] }, ingestKey);
    assert.equal(status, 200, JSON.stringify(body));
    observed = body.executions[0].runId;
  });

  await step("5 keep a success, a wrong decision and a crash", async () => {
    wrong = await runAgent(studio, ingestKey, project);
    crashed = await runAgent(studio, ingestKey, project, { TRIAGE_INCIDENT_ID: "INC-0000" });
    assert.equal(wrong.output.severity, "SEV3");
    assert.notEqual(crashed.code, 0);
    const { runs } = await studio.ok("GET", `/api/runs?projectId=${project}`);
    assert.equal(runs.length, 6);
    assert.equal(runs.filter((r) => r.status === "failed").length, 2);
    // Telemetry says what happened. It is not enough to replay, and the server says so.
    const eligibility = async (id) => (await studio.ok("GET", `/api/runs/${id}/replay-eligibility`)).host_replay;
    assert.deepEqual([await eligibility(observed), await eligibility(wrong.run_id)], ["UNSUPPORTED", "STRICT"]);
    return { runs: runs.length, telemetry_only: "UNSUPPORTED for replay" };
  });

  const before = await sideEffects();
  const host = (command, file, args) => reeprov([command, "--run", wrong.run_id, "--adapter", at("agent/adapter.mjs"), "--server", studio.url, "--upload", "--sign-key", "runner.pem", "--out", file, ...args], { REEPROV_RUNNER_CREDENTIAL: runnerKey })
    .then(async () => JSON.parse(await readFile(at("agent", file), "utf8")));

  await step("6 replay the wrong run offline, signed, without repeating a side effect", async () => {
    replay = await host("host-replay", "replay.json", []);
    assert.deepEqual([replay.status, replay.verification], ["MATCHED", "VERIFIED"]);
    assert.deepEqual(await sideEffects(), before);
    const { replays } = await studio.ok("GET", `/api/runs/${wrong.run_id}/reliability`);
    assert.ok(JSON.stringify(replays).includes('"SIGNED"'), JSON.stringify(replays));
    return { boundaries_substituted: replay.boundaries_substituted };
  });

  await step("7 restore a checkpoint and continue from it, unchanged", async () => {
    await writeFile(at("agent/none.json"), "[]");
    const same = await host("host-fork", "same.json", ["--checkpoint", "after_evidence", "--mutations", "none.json"]);
    assert.equal(same.resume_proof.prefix_steps_executed, 0);
    assert.equal(same.child_artifact.evidence.final_outcome.payload.severity, "SEV3");
    const { assessments } = await studio.ok("GET", `/api/runs/${wrong.run_id}/checkpoints`);
    assert.equal(assessments.find((c) => c.checkpoint_id === "after_evidence").status, "RESTORABLE");
    assert.deepEqual(await sideEffects(), before);
  });

  await step("8 fork with the fix, and let the server verify the improvement in an investigation", async () => {
    await writeFile(at("agent/fix.json"), JSON.stringify(FIX));
    const definition = JSON.parse(await readFile(join(example, "eval-suite.json"), "utf8"));
    delete definition.content_hash;
    await studio.ok("POST", "/api/evals/suites", { ...definition, suite_id: suite, project_id: project });
    let { investigation } = await studio.ok("POST", "/api/investigations", { projectId: project, baselineRunId: wrong.run_id, title: "Payment incident deferred" });
    const act = async (action, fields = {}) => {
      const body = await studio.ok("PATCH", `/api/investigations/${investigation.id}`, { action, expectedVersion: investigation.version, ...fields });
      ({ investigation } = body);
      return body;
    };
    await act("add_hypothesis", { statement: "Policy v1 ignores customer impact." });
    const { experiment } = await act("create_experiment", {
      mode: "controlled_checkpoint_fork", checkpointId: "after_evidence", mutations: FIX, hypothesisId: investigation.hypotheses[0].id,
      runtimeAdapterId: "example.incident-triage", evaluationSuiteId: suite, evaluationSuiteVersion: 1,
    });
    fork = await host("host-fork", "fork.json", ["--checkpoint", "after_evidence", "--mutations", "fix.json"]);
    assert.equal(fork.child_artifact.evidence.final_outcome.payload.severity, "SEV1");
    const claim = await studio.api("PATCH", `/api/investigations/${investigation.id}`, { action: "resolve", expectedVersion: investigation.version, resolutionKind: "verified_improvement", summary: "trust me", verified: true });
    assert.ok(claim.status >= 400, "a claim was accepted");
    const experimentId = experiment.id;
    await act("associate_candidate", { experimentId, candidateRunId: fork.child_artifact.identity.run_id, replayId: replay.replay_id, correlationNonce: experiment.hostCorrelation?.nonce });
    await act("compare_experiment", { experimentId });
    await act("evaluate_experiment", { experimentId, evaluationSuiteId: suite, evaluationSuiteVersion: 1 });
    const { verification } = await act("verify_experiment", { experimentId });
    assert.equal(verification.decision, "VERIFIED_IMPROVEMENT", JSON.stringify(verification));
    return { decision: verification.decision };
  });

  const dataset = { dataset_id: `incidents-${stamp}`, dataset_version: 1 };
  let approved;
  await step("9 evaluate against a dataset version that nobody can change", async () => {
    const cases = Object.keys(CASES).map((case_id) => ({ case_id, name: case_id, input: { incident_id: "INC-2041" } }));
    await studio.ok("POST", "/api/evals/datasets", { dataset_id: dataset.dataset_id, project_id: project, name: "Incidents", cases });
    approved = await candidate(studio, ingestKey, project, FIXED, "approved.json");
    const { status, body } = await studio.api("POST", "/api/evals/runs", { suite_id: suite, suite_version: 1, ...dataset, case_runs: approved }, gateKey);
    assert.deepEqual([status, body.evaluation_run?.summary?.suite_verdict], [201, "PASSED"], JSON.stringify(body));
    const changed = await studio.api("POST", "/api/evals/datasets", { dataset_id: dataset.dataset_id, version: 1, project_id: project, name: "Incidents", cases: cases.slice(1) });
    const { dataset: kept } = await studio.ok("GET", `/api/evals/datasets?id=${dataset.dataset_id}&version=1`);
    assert.equal(kept.cases.length, 2);
    return { change_answered_with: changed.status };
  });

  await step("10 approve a baseline, which only the owner can", async () => {
    const body = { project_id: project, eval_suite_id: suite, eval_suite_version: 1, ...dataset, case_runs: approved, approval_reason: "First version" };
    assert.equal((await studio.api("POST", "/api/baselines", body, gateKey)).status, 403);
    baseline = (await studio.ok("POST", "/api/baselines", body)).baseline.baseline_id;
  });

  await step("11, 12 the pipeline outside refuses the agent that got worse", async () => {
    await candidate(studio, ingestKey, project, undefined, "regressed.json");
    refusal = await pipeline(studio, gateKey, baseline, "regressed.json", "regressed");
    assert.deepEqual([refusal.code, refusal.status], [1, "FAIL"], JSON.stringify(refusal));
    // Without an answer there is no release either.
    assert.equal((await pipeline(studio, "ree_gate_wrong", baseline, "regressed.json", "x")).code, 3);
    return { exit_code: refusal.code, reasons: refusal.reason_codes };
  });

  await step("13 and accepts the corrected one", async () => {
    await candidate(studio, ingestKey, project, FIXED, "corrected.json");
    acceptance = await pipeline(studio, gateKey, baseline, "corrected.json", "corrected");
    assert.deepEqual([acceptance.code, acceptance.status], [0, "PASS"], JSON.stringify(acceptance));
    return { exit_code: acceptance.code };
  });

  await step("14 an application reads the results with a key that can do nothing else", async () => {
    const decision = await studio.api("GET", `/api/regressions/gate?id=${refusal.gate_id}`, undefined, readKey);
    assert.deepEqual([decision.status, decision.body.authorizes_release], [200, false]);
    assert.equal((await studio.api("GET", `/api/runs/${wrong.run_id}/reliability`, undefined, readKey)).status, 200);
    for (const [method, path, body] of [["GET", `/api/runs/${wrong.run_id}/canonical`], ["GET", "/api/projects"], ["POST", "/api/regressions/gate", { baseline_id: baseline, candidate_run_id: good.run_id }], ["DELETE", `/api/projects/${project}?confirmation=${project}`]]) {
      assert.equal((await studio.api(method, path, body, readKey)).status, 403, `${method} ${path}`);
    }
  });

  const ids = [good.run_id, wrong.run_id, observed, fork.child_artifact.identity.run_id];
  await step(`15 export the project from ${kind(databases[0])}`, async () => {
    await reeprov(["project", "export", "--project", project, "--out", "project.json"], owner());
    const text = await readFile(at("agent/project.json"), "utf8");
    for (const secret of [ingestKey, runnerKey, gateKey, readKey, accessKey]) assert.ok(!text.includes(secret), "a key is in the archive");
    return { bytes: text.length, entries: JSON.parse(text).entries.length };
  });

  await step(`16 restore it into ${kind(databases[1])}, on another server`, async () => {
    await restored.start();
    await reeprov(["project", "import", "--from", "project.json"], owner(restored));
    assert.equal((await restored.api("GET", `/api/runs/${wrong.run_id}/reliability`, undefined, readKey)).status, 401, "a credential came along");
  });

  await step("17 the restored evidence is intact and leads to the same decisions", async () => {
    for (const id of ids) assert.deepEqual(await read(id, restored), await read(id));
    for (const { gate_id } of [refusal, acceptance]) {
      const [a, b] = await Promise.all([studio, restored].map((s) => s.ok("GET", `/api/regressions/gate?id=${gate_id}`)));
      assert.deepEqual([b.current, b.authorizes_release, b.exit_code, b.gateResult], [a.current, a.authorizes_release, a.exit_code, a.gateResult]);
    }
    const key = await issue(project, "gate", restored);
    for (const [runs, was] of [["regressed.json", refusal], ["corrected.json", acceptance]]) {
      const again = await pipeline(restored, key, baseline, runs, "after the move");
      assert.deepEqual([again.code, again.status, again.reason_codes], [was.code, was.status, was.reason_codes]);
    }
    const signed = await restored.ok("GET", `/api/runs/${wrong.run_id}/reliability`);
    assert.ok(JSON.stringify(signed.replays).includes('"SIGNED"'));
    for (const [store, url] of [["store", databases[0]], ["store-restored", databases[1]]]) {
      const report = JSON.parse(await reeprov(["storage", "verify"], { REEPROV_STORE_DIR: at(store), REEPROV_HOME: at(store), ...(url ? { DATABASE_URL: url } : {}) }));
      assert.deepEqual(report.problems, []);
    }
  });

  await step("a killed server has everything again after its restart", async () => {
    const was = await read(wrong.run_id);
    await studio.kill();
    await studio.start();
    assert.deepEqual(await read(wrong.run_id), was);
  });

  if (!options.earlier) skipped.push("18 upgrade: no package of an earlier release was given");
  else await step("18 replace the earlier release by this one, on the store that it wrote", async () => {
    await Promise.all([studio.kill(), restored.kill()]);
    const settings = { accessKey, store: at("store-upgraded"), databaseUrl: undefined };
    const earlier = new StudioServer({ ...settings, installed: at("server-earlier") });
    const later = new StudioServer({ ...settings, installed: at("server-earlier") });
    upgraded.push(earlier, later);
    await install(at("server-earlier"), resolve(options.earlier));
    await earlier.start();
    const from = (await earlier.ok("GET", "/api/contracts")).api.server_version;
    const old = `${project}-old`;
    const { rawIngestKey } = await earlier.ok("POST", "/api/projects", { id: old, name: "Old" });
    const run = await runAgent(earlier, rawIngestKey, old);
    const kept = await read(run.run_id, earlier);
    await earlier.kill();
    // As an operator does it: the same directory, the new package.
    await install(at("server-earlier"), artifact(/^reeprov-\d/));
    await later.start();
    assert.deepEqual(await read(run.run_id, later), kept);
    assert.equal((await runAgent(later, rawIngestKey, old)).code, 0, "the ingest key of before still works");
    assert.equal((await later.ok("GET", `/api/runs?projectId=${old}`)).runs.length, 2);
    return { from };
  });
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await Promise.all([studio, restored, ...upgraded].map((server) => server.kill()));
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => console.log(`Left behind: ${work}`));
}
const report = {
  result: failure ? "fail" : "pass", recorded_in: kind(databases[0]), restored_in: kind(databases[1]),
  platform: `${process.platform} ${arch()} ${release()}`, node: process.version, python: versions.python,
  finished_at: new Date().toISOString(), version: manifest.version, commit: manifest.commit,
  packages: Object.fromEntries(manifest.artifacts.map((a) => [a.file, a.sha256])), steps, not_run: skipped,
  ...(failure ? { error: String(failure.message ?? failure).slice(0, 2000) } : {}),
};
if (process.env.LIFECYCLE_EVIDENCE) await writeFile(process.env.LIFECYCLE_EVIDENCE, `${JSON.stringify(report, null, 2)}\n`);
for (const name of skipped) console.log(`not run: ${name}`);
console.log(`Lifecycle with the packages: ${report.result} (${steps.length} steps, ${report.recorded_in} to ${report.restored_in})`);
if (failure) process.exitCode = 1;
