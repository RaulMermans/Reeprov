#!/usr/bin/env node
/**
 * Golden lifecycle: one agent failure taken from capture to regression gate.
 *
 * Runs the production server, the incident-triage agent in its own process and
 * directory with the packed SDK, and the shipped CLI. Everything goes over HTTP;
 * nothing is seeded. Needs `npm run build` first.
 *
 * Set GOLDEN_DATABASE_URL to use Postgres. Without it the file store is used.
 * Set GOLDEN_EVIDENCE to write the step results to that file.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import console from "node:console";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const example = join(root, "examples/external-agents/incident-triage");
const databaseUrl = process.env.GOLDEN_DATABASE_URL;
const stamp = Date.now().toString(36);
const ACCESS_KEY = `golden-access-${stamp}`;
const FIX = [
  { mutation_id: "impact", mutation_type: "state_patch", target_identifier: "/config/triage_policy/consider_customer_impact", description: "Consider customer impact", mutated_value: true },
  { mutation_id: "version", mutation_type: "state_patch", target_identifier: "/config/triage_policy/version", description: "Policy version v2", mutated_value: "v2" },
];
const FIXED_POLICY = JSON.stringify({ consider_customer_impact: true, version: "v2" });

const work = await mkdtemp(join(tmpdir(), "reeprov-golden-"));
const store = join(work, "store");
const agentDir = join(work, "agent");
const steps = [];
let base = "";
let server;

async function step(name, run) {
  const detail = await run();
  steps.push({ step: name, result: "pass", ...(detail ? { detail } : {}) });
  console.log(`ok   ${name}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Environment without the caller's Reeprov or database settings. */
function cleanEnv(extra) {
  const inherited = Object.entries(process.env).filter(([name]) => !/^(REEPROV|AGENTPULSE|TRIAGE)_|^DATABASE_URL$/.test(name));
  return { ...Object.fromEntries(inherited), ...extra };
}

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["bin/start-reeprov.mjs"], {
    cwd: root,
    env: cleanEnv({
      REEPROV_MODE: "self_hosted",
      REEPROV_HOST: "127.0.0.1",
      REEPROV_PORT: String(port),
      REEPROV_ACCESS_KEY: ACCESS_KEY,
      REEPROV_STORE_DIR: store,
      REEPROV_HOME: store,
      ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
    }),
    stdio: ["ignore", "ignore", process.env.GOLDEN_VERBOSE ? "inherit" : "ignore"],
    detached: true,
  });
  for (let i = 0; i < 120; i++) {
    if (await globalThis.fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return;
    await sleep(250);
  }
  throw new Error("The server did not start.");
}

/** Kills the server's process group, as a crash would. */
async function killServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise((resolve) => server.once("exit", resolve));
  try {
    process.kill(-server.pid, "SIGKILL");
  } catch {
    return;
  }
  await exited;
}

async function api(method, path, body, key = ACCESS_KEY) {
  const res = await globalThis.fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(key ? { "x-reeprov-key": key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function ok(method, path, body) {
  const res = await api(method, path, body);
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.body).slice(0, 500)}`);
  return res.body;
}

const outbox = async (file) =>
  (await readFile(join(agentDir, "outbox", file), "utf8").catch(() => "")).split("\n").filter(Boolean).length;

async function runAgent(ingestKey, projectId, env = {}) {
  try {
    const { stdout } = await exec(process.execPath, ["run-live.mjs"], {
      cwd: agentDir,
      env: cleanEnv({ TRIAGE_METRIC_SAMPLES: "400", REEPROV_ENABLED: "true", REEPROV_URL: base, REEPROV_INGEST_KEY: ingestKey, REEPROV_PROJECT_ID: projectId, ...env }),
    });
    return { code: 0, ...JSON.parse(stdout.trim().split("\n").at(-1)) };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stderr: error.stderr };
  }
}

async function cli(...args) {
  const out = join(work, `${args[0]}.json`);
  await exec(process.execPath, [join(root, "bin/reeprov.mjs"), ...args, "--server", base, "--upload", "--out", out], {
    cwd: root,
    env: cleanEnv({ REEPROV_ACCESS_KEY: ACCESS_KEY, REEPROV_STORE_DIR: join(work, "cli-store") }),
  });
  return JSON.parse(await readFile(out, "utf8"));
}

async function installAgent() {
  const sdk = join(work, "sdk");
  await cp(join(root, "packages/client-typescript"), sdk, {
    recursive: true,
    filter: (path) => !/client-typescript\/(node_modules|dist)/.test(path),
  });
  await exec(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", sdk, "--typeRoots", join(root, "node_modules/@types")]);
  const { stdout } = await exec("npm", ["pack", "--silent", "--ignore-scripts"], { cwd: sdk });
  await cp(example, agentDir, { recursive: true });
  await exec("npm", ["install", "--silent", "--offline", "--no-audit", "--no-fund", join(sdk, stdout.trim())], { cwd: agentDir });
}

async function main() {
  await Promise.all([installAgent(), startServer()]);
  const projectId = `golden-${stamp}`;
  const run = (id) => ok("GET", `/api/runs/${id}/canonical`);
  let key, otherKey, failing, fixed, replay, fork, inv, experimentId, baselineId;
  const act = async (action, fields = {}) => {
    const body = await ok("PATCH", `/api/investigations/${inv.id}`, { action, expectedVersion: inv.version, ...fields });
    inv = body.investigation;
    return body;
  };

  await step("connect: create two projects, each with its own ingest key", async () => {
    key = (await ok("POST", "/api/projects", { id: projectId, name: "Golden" })).rawIngestKey;
    otherKey = (await ok("POST", "/api/projects", { id: `${projectId}-other`, name: "Other" })).rawIngestKey;
    assert.ok(key && otherKey && key !== otherKey);
  });

  await step("authenticate: a missing key and another project's key are refused", async () => {
    assert.equal((await api("GET", "/api/runs", undefined, null)).status, 401);
    const foreign = await api("POST", "/api/runs/start", { project_id: projectId, project_name: "Golden", workflow_id: "w" }, otherKey);
    assert.ok([401, 403].includes(foreign.status), `foreign key got ${foreign.status}`);
    assert.ok([401, 403].includes((await api("GET", `/api/projects/${projectId}`, undefined, key)).status), "ingest key opened the dashboard");
  });

  await step("capture: a successful run, a wrong decision, and a crash", async () => {
    fixed = await runAgent(key, projectId, { TRIAGE_POLICY: FIXED_POLICY });
    failing = await runAgent(key, projectId);
    const crash = await runAgent(key, projectId, { TRIAGE_INCIDENT_ID: "INC-0000" });
    assert.equal(fixed.output.severity, "SEV1");
    assert.equal(failing.output.severity, "SEV3");
    assert.notEqual(crash.code, 0);
    assert.ok([...fixed.acks, ...failing.acks].every((ack) => ack.ok));
    assert.deepEqual([await outbox("pages.jsonl"), await outbox("tickets.jsonl")], [1, 1]);
    const { runs } = await ok("GET", `/api/runs?projectId=${projectId}`);
    assert.deepEqual(runs.map((r) => r.status).sort(), ["completed", "completed", "failed"]);
  });

  await step("inspect: boundaries and checkpoints are stored in order", async () => {
    const artifact = await run(failing.run_id);
    assert.equal(artifact.identity.project_id, projectId);
    assert.deepEqual(artifact.boundaries.map((b) => b.sequence_index), [0, 1, 2, 3, 4]);
    assert.deepEqual(artifact.checkpoints.map((c) => c.checkpoint_id).sort(), ["after_evidence", "start"]);
    return { boundaries: artifact.boundaries.length, checkpoints: artifact.checkpoints.length };
  });

  await step("diagnose: open an investigation and record a hypothesis", async () => {
    inv = (await ok("POST", "/api/investigations", { projectId, baselineRunId: failing.run_id, title: "Payment incident deferred" })).investigation;
    await act("add_hypothesis", { statement: "Policy v1 ignores customer impact." });
    assert.equal(inv.hypotheses.length, 1);
  });

  await step("refuse: a caller cannot declare a verified improvement", async () => {
    const res = await api("PATCH", `/api/investigations/${inv.id}`, {
      action: "resolve", expectedVersion: inv.version, resolutionKind: "verified_improvement", summary: "trust me",
      verificationStatus: "verified", verified: true,
    });
    assert.ok(res.status >= 400 && res.body.code === "unverified_claim", `${res.status} ${JSON.stringify(res.body)}`);
  });

  await step("reproduce: host replay matches and repeats no side effect", async () => {
    replay = await cli("host-replay", "--run", failing.run_id, "--adapter", join(agentDir, "adapter.mjs"));
    assert.deepEqual([replay.status, replay.verification], ["MATCHED", "VERIFIED"]);
    assert.deepEqual([await outbox("pages.jsonl"), await outbox("tickets.jsonl")], [1, 1]);
    return { boundaries_substituted: replay.boundaries_substituted, host_steps: replay.steps_executed };
  });

  await step("experiment: fork from the checkpoint with only the fix changed", async () => {
    const mutations = join(work, "fix.json");
    await writeFile(mutations, JSON.stringify(FIX));
    const created = await act("create_experiment", {
      mode: "controlled_checkpoint_fork", checkpointId: "after_evidence", mutations: FIX, hypothesisId: inv.hypotheses[0].id,
      runtimeAdapterId: "example.incident-triage", evaluationSuiteId: "incident-triage-domain", evaluationSuiteVersion: 1,
    });
    experimentId = created.experiment.id;
    fork = await cli("host-fork", "--run", failing.run_id, "--adapter", join(agentDir, "adapter.mjs"), "--checkpoint", "after_evidence", "--mutations", mutations);
    assert.equal(fork.status, "COMPLETED");
    assert.equal(fork.resume_proof.prefix_steps_executed, 0);
    assert.deepEqual([await outbox("pages.jsonl"), await outbox("tickets.jsonl")], [1, 1]);
    await act("associate_candidate", {
      experimentId, candidateRunId: fork.child_artifact.identity.run_id, replayId: replay.replay_id,
      correlationNonce: created.experiment.hostCorrelation?.nonce,
    });
  });

  await step("refuse: no verification before comparison and evaluation", async () => {
    const res = await api("PATCH", `/api/investigations/${inv.id}`, { action: "verify_experiment", expectedVersion: inv.version, experimentId });
    if (res.status < 300) {
      inv = res.body.investigation;
      assert.notEqual(res.body.verification.decision, "VERIFIED_IMPROVEMENT");
      return { decision: res.body.verification.decision };
    }
    return { status: res.status, code: res.body.code };
  });

  await step("verify: comparison and the deterministic suite support the fix", async () => {
    await ok("POST", "/api/evals/suites", JSON.parse(await readFile(join(example, "eval-suite.json"), "utf8")));
    await act("compare_experiment", { experimentId });
    await act("evaluate_experiment", { experimentId, evaluationSuiteId: "incident-triage-domain", evaluationSuiteVersion: 1 });
    const { verification } = await act("verify_experiment", { experimentId });
    assert.equal(verification.decision, "VERIFIED_IMPROVEMENT", JSON.stringify(verification));
    await act("resolve", { resolutionKind: "verified_improvement", summary: "Policy v2 pages on-call.", experimentId });
    assert.equal(inv.resolution.verificationStatus, "verified");
    return { decision: verification.decision };
  });

  await step("prevent: the fixed run becomes the baseline and passes its gate", async () => {
    const { baseline } = await ok("POST", "/api/baselines", { project_id: projectId, run_id: fixed.run_id, eval_suite_id: "incident-triage-domain", approved_by: "golden" });
    baselineId = baseline.baseline_id;
    const again = await runAgent(key, projectId, { TRIAGE_POLICY: FIXED_POLICY });
    const gate = await ok("POST", "/api/regressions/gate", { baseline_id: baselineId, candidate_run_id: again.run_id });
    assert.equal(gate.exit_code, 0, JSON.stringify(gate.gateResult));
    return { status: gate.status, exit_code: gate.exit_code };
  });

  const rejectRegression = async () => {
    const bad = await runAgent(key, projectId);
    const gate = await ok("POST", "/api/regressions/gate", { baseline_id: baselineId, candidate_run_id: bad.run_id });
    assert.deepEqual([gate.status, gate.exit_code], ["FAIL", 1]);
    return { status: gate.status, exit_code: gate.exit_code };
  };
  await step("prevent: a new run with the old policy is rejected", rejectRegression);

  await step("restart: evidence, investigation and gate survive a killed server", async () => {
    const before = { artifact: await run(failing.run_id), investigation: inv };
    await killServer();
    await assert.rejects(globalThis.fetch(`${base}/api/health`));
    // With a database, the server's own disk may go with it.
    if (databaseUrl) await rm(store, { recursive: true, force: true });
    await startServer();
    assert.deepEqual(await run(failing.run_id), before.artifact);
    const reopened = (await ok("GET", `/api/investigations/${inv.id}`)).investigation;
    assert.deepEqual(reopened, before.investigation);
    assert.equal((await ok("GET", `/api/runs/${failing.run_id}/replays`)).replays.length, 1);
    return rejectRegression();
  });

  await step("isolate: deleting the project removes its evidence and keeps the other", async () => {
    await ok("DELETE", `/api/projects/${projectId}?confirmation=${projectId}`);
    assert.equal((await api("GET", `/api/runs/${failing.run_id}/canonical`)).status, 404);
    assert.equal((await api("GET", `/api/investigations/${inv.id}`)).status, 404);
    assert.equal((await ok("GET", `/api/baselines?project_id=${projectId}`)).baselines.length, 0);
    await ok("GET", `/api/projects/${projectId}-other`);
  });
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await killServer();
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const report = {
  result: failure ? "fail" : "pass",
  backend: databaseUrl ? "postgres" : "file",
  finished_at: new Date().toISOString(),
  node: process.version,
  steps,
  ...(failure ? { error: String(failure.message ?? failure).slice(0, 500) } : {}),
};
if (process.env.GOLDEN_EVIDENCE) {
  await mkdir(dirname(process.env.GOLDEN_EVIDENCE), { recursive: true });
  await writeFile(process.env.GOLDEN_EVIDENCE, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(`golden lifecycle on ${report.backend}: ${report.result} (${steps.length} steps)`);
process.exitCode = failure ? 1 : 0;
