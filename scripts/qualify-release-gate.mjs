#!/usr/bin/env node
/**
 * Release gate qualification: an outside project whose pipeline refuses a
 * regressed agent and accepts the corrected one.
 *
 * The project is a copy of examples/release-gate in a directory of its own. It
 * gets the packed SDK and the gate file, and nothing else of this repository.
 * It talks to a production server over HTTP, with the keys a pipeline has.
 * Needs `npm run build` first.
 *
 * With REEPROV_INSTALLED, that server is the installed npm package.
 *
 * GATE_DATABASE_URL uses PostgreSQL, and files for the server that the project
 * is recovered on. GATE_SDK=published installs the SDK from
 * npm. GATE_EVIDENCE writes the results to that file.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { StudioServer, cleanEnv, packTypescriptSdk, root } from "./lib/studio-server.mjs";

const databaseUrl = process.env.GATE_DATABASE_URL;
const published = process.env.GATE_SDK === "published";
const stamp = `${Date.now().toString(36)}${process.pid}`;
const project = `refunds-${stamp}`;
const accessKey = `owner-${stamp}`;
const work = await mkdtemp(join(tmpdir(), "reeprov-gate-"));
const app = join(work, "refund-agent");
const studio = new StudioServer({ accessKey, store: join(work, "store"), databaseUrl, verbose: Boolean(process.env.GATE_VERBOSE) });
/** The server that the project moves to: always on files. */
const other = new StudioServer({ accessKey, store: join(work, "other-store") });
const steps = [];
/** Everything that a pipeline would have logged. */
const logged = [];
let keys;
let baseline;

async function step(name, run) {
  const detail = await run();
  steps.push({ step: name, result: "pass", ...(detail ? { detail } : {}) });
  console.log(`ok   ${name}${detail?.exit_code === undefined ? "" : ` (${detail.status}, exit ${detail.exit_code})`}`);
}

/** Runs a command in the project's directory with exactly this environment. */
function sh(file, args, env = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { cwd: app, env: cleanEnv(env) }, (error, stdout, stderr) => {
      logged.push(stdout, stderr);
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}
async function must(file, args, env) {
  const result = await sh(file, args, env);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}
const owner = () => ({ REEPROV_URL: studio.url, REEPROV_ACCESS_KEY: accessKey, REEPROV_PROJECT_ID: project });
const pipeline = () => ({ REEPROV_URL: studio.url, REEPROV_PROJECT_ID: project, REEPROV_INGEST_KEY: keys.REEPROV_INGEST_KEY, REEPROV_GATE_KEY: keys.REEPROV_GATE_KEY });

const record = async (config, out, dataset = "refund-cases@1") => {
  await must("node", ["run-cases.mjs", "--config", `config/${config}.json`, "--dataset", dataset, "--out", out], pipeline());
  return JSON.parse(await readFile(join(app, out), "utf8"));
};
/** The pipeline's gate step. Returns the exit code of the process and the file it wrote. */
async function gate(cases, args = [], env = {}) {
  await rm(join(app, "reeprov-gate.json"), { force: true });
  const { code, stdout } = await sh("node", ["reeprov-gate.mjs", "--baseline", baseline, "--cases", cases, "--output", "reeprov-gate.json", ...args], { REEPROV_URL: studio.url, REEPROV_GATE_KEY: keys.REEPROV_GATE_KEY, ...env });
  const decision = JSON.parse(await readFile(join(app, "reeprov-gate.json"), "utf8"));
  assert.equal(decision.exit_code, code);
  return { code, stdout, decision, detail: { status: decision.status, exit_code: code, reasons: decision.reason_codes ?? [decision.error.code], ...(decision.gate_id ? { gate_id: decision.gate_id } : {}) } };
}
const expectGate = async (code, reasons, ...args) => {
  const result = await gate(...args);
  assert.equal(result.code, code, JSON.stringify(result.decision.gateResult?.failure_reasons ?? result.decision));
  assert.deepEqual(result.detail.reasons, reasons);
  return result.detail;
};

async function installProject() {
  await cp(join(root, "examples/release-gate"), app, { recursive: true });
  await cp(join(root, "integrations/ci/reeprov-gate.mjs"), join(app, "reeprov-gate.mjs"));
  const install = published ? [] : ["--offline", await packTypescriptSdk(join(work, "sdk"))];
  await must("npm", ["install", "--silent", "--no-audit", "--no-fund", ...install]);
}

async function main() {
  await Promise.all([installProject(), studio.start()]);

  await step("the project imports only the SDK, its own files and Node", async () => {
    const files = (await readdir(app, { withFileTypes: true })).filter((f) => f.isFile() && f.name.endsWith(".mjs"));
    const imports = (await Promise.all(files.map((f) => readFile(join(app, f.name), "utf8")))).flatMap((text) => [...text.matchAll(/^import .*from "([^"]+)"/gm)].map((m) => m[1]));
    assert.deepEqual([...new Set(imports.filter((i) => !i.startsWith("node:")))].sort(), ["./agent.mjs", "@reeprov/client"]);
    return { sdk: JSON.parse(await readFile(join(app, "node_modules/@reeprov/client/package.json"), "utf8")).version, source: published ? "npm" : "packed from this commit" };
  });

  await step("the owner sets up the project, its keys, the suite and the dataset", async () => {
    await must("node", ["setup.mjs"], owner());
    keys = Object.fromEntries((await readFile(join(app, "keys.env"), "utf8")).trim().split("\n").map((l) => l.split("=")));
    await rm(join(app, "keys.env"));
    assert.match(keys.REEPROV_GATE_KEY, /^ree_gate_/);
  });

  await step("the owner approves the first version as the baseline", async () => {
    await record("approved", "runs-approved.json");
    baseline = await must("node", ["setup.mjs", "--baseline", "runs-approved.json"], owner());
  });

  let refused;
  await step("candidate A lost its refund limit: the gate refuses it", async () => {
    await record("regressed", "runs-a.json");
    const result = await gate("runs-a.json", ["--ref", "candidate-a"]);
    assert.deepEqual([result.code, result.decision.status], [1, "FAIL"]);

    assert.match(result.decision.gateResult.failure_reasons.join("\n"), /over-limit/);
    assert.deepEqual(result.decision.reason_codes, ["CRITICAL_FAILURE", "REGRESSION"]);
    refused = result.decision;
    return result.detail;
  });

  let accepted;
  await step("candidate B has it again: the same gate accepts it", async () => {
    await record("fixed", "runs-b.json");
    accepted = await expectGate(0, [], "runs-b.json", ["--ref", "candidate-b", "--suite", "refund-checks@1", "--dataset", "refund-cases@1"]);
    return accepted;
  });

  await step("a repeated gate step finds the first decision", async () => {
    const again = await gate("runs-b.json", ["--ref", "candidate-b"]);
    assert.deepEqual([again.decision.gate_id, again.decision.repeated], [accepted.gate_id, true]);
    return again.detail;
  });

  await step("a case without a run leaves the gate undecided", async () => {
    const rest = JSON.parse(await readFile(join(app, "runs-b.json"), "utf8"));
    delete rest["over-limit"];
    await writeFile(join(app, "runs-partial.json"), JSON.stringify(rest));
    return expectGate(2, ["MISSING_EVIDENCE"], "runs-partial.json");
  });

  await step("a released dataset cannot change, and its next version is not comparable", async () => {
    const dataset = JSON.parse(await readFile(join(app, "dataset.json"), "utf8"));
    dataset.cases[1].expected = { decision: "refund", refund_issued: true };
    const change = (version) => studio.api("POST", "/api/evals/datasets", { ...dataset, version, project_id: project });
    assert.equal((await change(1)).status, 409);
    assert.equal((await change(2)).status, 201);
    await expectGate(1, refused.reason_codes, "runs-a.json", ["--ref", "candidate-a"]);
    return expectGate(2, ["DATASET_MISMATCH"], "runs-a.json", ["--dataset", "refund-cases@2"]);
  });

  await step("the pipeline's keys cannot change what the gate measures", async () => {
    const baselineBody = { action: "revoke", baseline_id: baseline };
    for (const key of Object.values(keys)) {
      for (const [path, body] of [["/api/evals/datasets", {}], ["/api/evals/suites", {}], ["/api/baselines", baselineBody], ["/api/regressions/policies", {}], ["/api/releases", {}], [`/api/projects/${project}/credentials`, {}]]) {
        assert.ok([401, 403].includes((await studio.api("POST", path, body, key)).status), path);
      }
      assert.ok([401, 403].includes((await studio.api("DELETE", `/api/projects/${project}?confirmation=${project}`, undefined, key)).status));
    }
    assert.equal((await studio.api("POST", "/api/regressions/gate", {}, keys.REEPROV_INGEST_KEY)).status, 403);
  });

  await step("a wrong key gives no decision", () => expectGate(3, ["invalid_credential"], "runs-b.json", [], { REEPROV_GATE_KEY: "ree_gate_wrong" }));

  await step("the decision, its evidence and its reasons can be read without Studio", async () => {
    const read = async (path) => {
      const { status, body } = await studio.api("GET", path, undefined, keys.REEPROV_GATE_KEY);
      assert.equal(status, 200, `${path}: ${JSON.stringify(body)}`);
      return body;
    };
    const stored = await read(`/api/regressions/gate?id=${refused.gate_id}`);
    assert.deepEqual([stored.gateResult.status, stored.current, stored.authorizes_release], ["FAIL", true, false]);
    assert.equal((await read(`/api/regressions/gate?id=${accepted.gate_id}`)).authorizes_release, true);
    const { candidate, dataset } = stored.gateResult.bindings;
    const { evaluation_run } = await read(`/api/evals/runs/${candidate.evaluation_run_id}`);
    assert.deepEqual([dataset.version, evaluation_run.summary.suite_verdict], [1, "FAILED"]);
    const failing = candidate.runs.find((r) => r.case_id === "over-limit").run_id;
    const reliability = await read(`/api/runs/${failing}/reliability`);
    assert.ok(reliability.gates.some((g) => g.gate_id === refused.gate_id && g.exit_code === 1));
    return { reason_codes: stored.gateResult.reason_codes };
  });

  await step("a failed execution is recorded as failed and never passes", async () => {
    const runs = await record("outage", "runs-outage.json");
    const { body } = await studio.api("GET", `/api/runs/${runs["small-refund"]}/reliability`, undefined, keys.REEPROV_READ_KEY);
    assert.deepEqual([body.status.toLowerCase(), body.evidence.state], ["failed", "FINISHED"]);
    const result = await gate("runs-outage.json", ["--ref", "candidate-outage"]);
    assert.notEqual(result.code, 0);
    return result.detail;
  });

  await step("a campaign measures every version twice with the same suite and dataset", async () => {
    await must("node", ["campaign.mjs", "--dataset", "refund-cases@1", "--suite", "refund-checks@1", "--repeat", "2", "approved", "regressed", "fixed"], pipeline());
    const { results } = JSON.parse(await readFile(join(app, "campaign.json"), "utf8"));
    const verdicts = results.map((r) => `${r.version} ${r.verdict}`);
    assert.deepEqual(verdicts, ["approved PASSED", "approved PASSED", "regressed FAILED", "regressed FAILED", "fixed PASSED", "fixed PASSED"]);
    return { evaluations: results.length };
  });

  await step("another application shows the runs with a key that can only read", async () => {
    const shown = await must("node", ["status.mjs", "runs-a.json"], { REEPROV_URL: studio.url, REEPROV_READ_KEY: keys.REEPROV_READ_KEY });
    assert.match(shown, /over-limit: completed, evidence finished; .*FAILED.*; .*FAIL \(candidate-a\)/);
    assert.equal((await studio.api("POST", "/api/regressions/gate", {}, keys.REEPROV_READ_KEY)).status, 403);
    return { first_line: shown.split("\n")[0] };
  });

  await step("the project moves to another server, which decides the same", async () => {
    await must("node", ["archive.mjs", "export", "project.json"], owner());
    await other.start();
    const there = { ...owner(), REEPROV_URL: other.url };
    await must("node", ["archive.mjs", "import", "project.json"], there);
    for (const [name, value] of Object.entries(keys)) {
      assert.ok(!(await readFile(join(app, "project.json"), "utf8")).includes(value), name);
      assert.ok([401, 403].includes((await other.api("GET", `/api/regressions/gate?id=${refused.gate_id}`, undefined, value)).status), name);
    }
    const kept = await other.ok("GET", `/api/regressions/gate?id=${refused.gate_id}`);
    assert.deepEqual(kept.gateResult.reason_codes, refused.reason_codes);
    const { key } = await other.ok("POST", `/api/projects/${project}/credentials`, { role: "gate", label: "ci" });
    const env = { REEPROV_URL: other.url, REEPROV_GATE_KEY: key };
    const a = await expectGate(1, refused.reason_codes, "runs-a.json", ["--ref", "moved-a"], env);
    const b = await expectGate(0, [], "runs-b.json", ["--ref", "moved-b"], env);
    await other.kill();
    return { regressed: a.status, fixed: b.status };
  });

  await step("a server that dies while it decides gives no decision, and nothing half-written", async () => {
    await studio.kill();
    await studio.start({ REEPROV_FAULT_POINT: "tx.before_commit" });
    const lost = await expectGate(3, ["unreachable"], "runs-b.json", ["--ref", "candidate-c", "--timeout", "20"]);
    await studio.stopped();
    await studio.start();
    const { gates } = await studio.ok("GET", `/api/regressions/gate?baseline_id=${baseline}`);
    assert.ok(!gates.some((g) => g.bindings.candidate_ref === "candidate-c"));
    const after = await gate("runs-b.json", ["--ref", "candidate-c"]);
    assert.deepEqual([after.code, after.decision.repeated], [0, false]);
    const kept = await gate("runs-a.json", ["--ref", "candidate-a"]);
    assert.deepEqual([kept.code, kept.decision.gate_id], [1, refused.gate_id]);
    return lost;
  });

  await step("a revoked key gives no decision", async () => {
    const { credentials } = await studio.ok("GET", `/api/projects/${project}/credentials`);
    const { credential_id } = credentials.find((c) => c.role === "gate");
    await studio.ok("DELETE", `/api/projects/${project}/credentials/${credential_id}`);
    return expectGate(3, ["invalid_credential"], "runs-b.json");
  });

  await step("deleting the project removes its suite, dataset, baseline and decisions", async () => {
    await studio.ok("DELETE", `/api/projects/${project}?confirmation=${project}`);
    for (const path of ["/api/evals/suites?id=refund-checks&version=1", "/api/evals/datasets?id=refund-cases&version=1", `/api/regressions/gate?id=${accepted.gate_id}`]) {
      assert.equal((await studio.api("GET", path)).status, 404, path);
    }
  });

  await step("the sample checks itself on that empty server, and leaves nothing behind", async () => {
    const output = await must("node", ["check.mjs"], { REEPROV_URL: studio.url, REEPROV_ACCESS_KEY: accessKey });
    assert.match(output, /^regressed: FAIL, exit code 1 .*\nfixed: PASS, exit code 0 .*\nfixed, without .* exit code 2 /);
    const { projects } = await studio.ok("GET", "/api/projects");
    assert.deepEqual(projects.filter((p) => JSON.stringify(p).includes("refund-check-")), []);
  });

  await step("an unavailable server gives no decision", async () => {
    await studio.kill();
    return expectGate(3, ["unreachable"], "runs-b.json");
  });

  await step("no key is in the output of the pipeline or in its files", async () => {
    const files = (await readdir(app, { withFileTypes: true })).filter((f) => f.isFile());
    const everything = [...logged, ...await Promise.all(files.map((f) => readFile(join(app, f.name), "utf8")))].join("\n");
    for (const secret of [accessKey, ...Object.values(keys)]) assert.ok(!everything.includes(secret));
    return { bytes_searched: everything.length };
  });
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await Promise.all([studio.kill(), other.kill()]);
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const report = { result: failure ? "fail" : "pass", store: databaseUrl ? "postgres" : "file", finished_at: new Date().toISOString(), node: process.version, steps, ...(failure ? { error: String(failure.message ?? failure).slice(0, 2000) } : {}) };
if (process.env.GATE_EVIDENCE) await writeFile(process.env.GATE_EVIDENCE, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Release gate qualification: ${report.result} (${steps.length} steps, ${report.store} store)`);
if (failure) process.exitCode = 1;
