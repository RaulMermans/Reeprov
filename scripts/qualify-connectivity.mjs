#!/usr/bin/env node
/**
 * Connectivity qualification: every method that onboarding offers, from a clean
 * install, in its own process, against the production server.
 *
 * Each method gets an empty directory, a project and a scoped key. The script
 * shown to users in Connect Agent is run as it is, then the shipped example,
 * then the cases that must be refused. What counts is the canonical run read
 * back from the server, and that it is unchanged after the server was killed.
 *
 *   npm run build && npm run test:connectivity [-- --only python-published,rest]
 *
 * Installs packages from npm and PyPI, so it is not part of `npm run ci`.
 * A package that cannot be installed is a failure, never a skip.
 *
 * CONNECTIVITY_PYTHON        Python to test with (default python3)
 * CONNECTIVITY_DATABASE_URL  use PostgreSQL instead of files
 * CONNECTIVITY_EVIDENCE      write the results to this file
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import console from "node:console";
import process from "node:process";
import { gzipSync } from "node:zlib";
import { CONNECT_METHODS, methodSelectableForOnboarding } from "../lib/studio/connectMethods.ts";
import { buildSetupSnippet } from "../lib/studio/setupSnippets.ts";
import { StudioServer, cleanEnv, packTypescriptSdk, root } from "./lib/studio-server.mjs";

const PYTHON = process.env.CONNECTIVITY_PYTHON ?? "python3";
const NPM_VERSION = "0.1.0-beta.1";
const PYPI_VERSION = "0.1.0b1";
const databaseUrl = process.env.CONNECTIVITY_DATABASE_URL;
const stamp = Date.now().toString(36);
const work = await mkdtemp(join(tmpdir(), "reeprov-connect-"));
const studio = new StudioServer({ accessKey: `connect-access-${stamp}`, store: join(work, "store"), databaseUrl });
const examples = join(root, "examples/connect");
const consumers = join(root, "scripts/connectivity");
const json = (stdout) => JSON.parse(stdout.trim().split("\n").at(-1));

/** Runs a program and returns its result; a non-zero exit is a result too. */
function run(file, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, maxBuffer: 1 << 24, timeout: 300_000 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") reject(error);
      else resolve({ code: error?.code ?? 0, stdout, stderr });
    });
  });
}

/** One method under test: its directory, project, key and results. */
class Subject {
  constructor(id, connect) {
    Object.assign(this, { id, connect, checks: [], versions: {}, runs: new Set(), dir: join(work, id), projectId: `${id}-${stamp}` });
  }

  async setup() {
    await mkdir(this.dir);
    this.key = (await studio.ok("POST", "/api/projects", { id: this.projectId, name: this.id })).rawIngestKey;
    this.other = `${this.projectId}-other`;
    this.otherKey = (await studio.ok("POST", "/api/projects", { id: this.other, name: "Other" })).rawIngestKey;
  }

  async check(name, body) {
    const detail = await body();
    this.checks.push({ check: name, result: "pass", ...(detail ? { detail } : {}) });
  }

  env(extra = {}) {
    return cleanEnv({
      REEPROV_URL: studio.url, REEPROV_INGEST_KEY: this.key, REEPROV_PROJECT_ID: this.projectId, REEPROV_WORKFLOW_ID: "main",
      ...(this.path ? { PATH: `${this.path}${delimiter}${process.env.PATH}` } : {}),
      ...extra,
    });
  }

  async exec(file, args = [], extra) {
    const result = await run(file, args, { cwd: this.dir, env: this.env(extra) });
    assert.equal(result.code, 0, `${basename(file)} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`.slice(-3000));
    return result.stdout;
  }

  async venv() {
    await this.exec(PYTHON, ["-m", "venv", "venv"]);
    this.path = join(this.dir, "venv/bin");
  }

  async runIds() {
    return (await studio.ok("GET", `/api/runs?projectId=${this.projectId}&limit=100`)).runs.map((r) => r.run_id);
  }

  /** Runs `body` and returns the canonical form of the one run it added. */
  async captured(body) {
    const before = new Set(await this.runIds());
    await body();
    const added = (await this.runIds()).filter((id) => !before.has(id));
    assert.equal(added.length, 1, `expected one new run, got ${added.length}`);
    return this.canonical(added[0]);
  }

  async canonical(runId) {
    const artifact = await studio.ok("GET", `/api/runs/${encodeURIComponent(runId)}/canonical`);
    assert.equal(artifact.identity.run_id, runId);
    assert.equal(artifact.identity.project_id, this.projectId, "stored under another project");
    this.runs.add(runId);
    return artifact;
  }

  /** The user's path: paste the onboarding script into an empty directory. */
  async snippet({ replace = [], files = [] } = {}) {
    let script = buildSetupSnippet({ language: "other", methodId: this.connect, projectId: this.projectId, projectName: this.id, endpoint: studio.url, ingestKey: this.key });
    for (const [from, to] of replace) {
      assert.ok(script.includes(from), `the snippet no longer contains "${from}"`);
      script = script.replace(from, to);
    }
    for (const file of files) await cp(join(examples, file), join(this.dir, basename(file)));
    await writeFile(join(this.dir, "setup.sh"), script);
    await this.check("onboarding script captures a run from an empty directory", async () => {
      const artifact = await this.captured(async () => {
        await this.exec("bash", ["-eo", "pipefail", "setup.sh"]);
      });
      assert.equal(artifact.execution.status, "completed");
      const [tool] = artifact.tools.filter((t) => t.tool_name === "lookup_account" && t.status === "completed");
      assert.ok(tool, `no completed lookup_account in ${JSON.stringify(artifact.tools)}`);
      return { run_id: artifact.identity.run_id };
    });
  }

  /** Every way a key can be wrong, for one way of sending. */
  async refusals(send) {
    await this.check("wrong, missing, foreign and revoked keys are refused and store nothing", async () => {
      const before = await this.runIds();
      assert.equal((await send("ree_live_wrong")).status, 401, "wrong key");
      assert.equal((await send(null)).status, 401, "missing key");
      assert.equal((await send(this.otherKey)).status, 403, "key of another project");
      await studio.ok("DELETE", `/api/projects/${this.projectId}/ingest-key`);
      assert.equal((await send(this.key)).status, 401, "revoked key");
      assert.deepEqual(await this.runIds(), before);
      const foreign = await studio.ok("GET", `/api/runs?projectId=${this.other}`);
      assert.deepEqual(foreign.runs, []);
    });
  }

  startRun(runId, key = this.key, projectId = this.projectId) {
    return studio.api("POST", "/api/runs/start", { run_id: runId, project_id: projectId, project_name: "p", workflow_id: "main", summary: "s" }, key);
  }
}

const event = (runId, id, fields = {}) => ({
  event_id: id, run_id: runId, workflow_id: "main", timestamp: "2026-01-01T00:00:00Z",
  event_type: "tool_call_completed", status: "completed", metadata: { tool_name: "lookup_account" }, ...fields,
});

const accepted = (res) => assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
const toolStates = (artifact) => Object.fromEntries(artifact.tools.map((t) => [t.tool_name, t.status]));

/** Telemetry is observation: whatever arrives, nothing about it may look replayable. */
async function assertObservational(subject, artifact) {
  assert.deepEqual(artifact.boundaries, [], "telemetry became an execution boundary");
  assert.deepEqual(artifact.checkpoints, [], "telemetry became a restorable checkpoint");
  assert.deepEqual(artifact.tools.filter((t) => t.replayability !== "UNKNOWN"), []);
  const { readiness } = await studio.ok("GET", `/api/projects/${subject.projectId}/readiness`);
  assert.equal(readiness.replayProjection.isFullyReplayable, false);
  assert.equal(readiness.replayProjection.canForkFromCheckpoint, false);
}

/**
 * A network that fails once per path. "drop" delivers the request and loses the
 * answer; "unavailable" answers 503 without delivering.
 */
async function flakyNetwork(mode, use) {
  const seen = new Set();
  const proxy = createServer((req, res) => {
    const failing = !seen.has(req.url);
    seen.add(req.url);
    if (failing && mode === "unavailable") {
      req.resume().on("end", () => res.writeHead(503).end());
      return;
    }
    const upstream = httpRequest(`${studio.url}${req.url}`, { method: req.method, headers: req.headers }, (answer) => {
      if (failing) return void answer.resume().on("end", () => res.destroy());
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`http://127.0.0.1:${proxy.address().port}`);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
}

/** Both SDKs, published and from this repository, have to pass the same cases. */
async function sdkCases(subject, { published, agent, consumer }) {
  await subject.check("example agent: a completed and a failed run", async () => {
    const good = await subject.captured(() => agent([]));
    assert.equal(good.execution.status, "completed");
    assert.deepEqual(toolStates(good), { lookup_account: "completed" });
    assert.deepEqual(good.models.map((m) => m.model_name), ["mock-classifier"]);
    assert.equal(good.tools[0].agent_id, `connect-${subject.connect}-agent`);
    assert.deepEqual(good.boundaries.map((b) => [b.sequence_index, b.boundary_type]), [[0, "tool_call"], [1, "model_call"]]);
    const bad = await subject.captured(() => assert.rejects(agent(["--fail"])));
    assert.equal(bad.execution.status, "failed");
    assert.deepEqual(toolStates(bad), { lookup_account: "failed" });
  });

  const verifyContract = async (runId, { exact = true } = {}) => {
    const artifact = await subject.canonical(runId);
    assert.equal(artifact.execution.status, "completed");
    const same = artifact.trajectory.filter((s) => s.step_id === `${runId}:same`);
    assert.deepEqual(same.map((s) => s.node_id), ["original"], "a repeated or conflicting event changed the record");
    assert.deepEqual(toolStates(artifact), { lookup_account: "completed", page_on_call: "failed" });
    assert.equal(artifact.tools.length, 2);
    assert.equal(artifact.models.length, 1);
    assert.ok(JSON.stringify(artifact.trajectory).includes("pager unavailable"), "the tool's error text was lost");
    const names = artifact.boundaries.map((b) => b.name);
    if (exact) assert.deepEqual(names, ["local/scripted", "lookup_account", "page_on_call"]);
    else assert.deepEqual([...new Set(names)], ["local/scripted", "lookup_account", "page_on_call"]);
    return { boundaries: names.length };
  };

  await subject.check("duplicate and conflicting events, model call, failed tool", async () => {
    const runId = `${subject.projectId}-contract`;
    const report = json(await consumer("contract", runId));
    for (const name of ["first", "duplicate", "model", "tool", "failedTool"]) assert.ok("ack" in report[name], `${name}: ${JSON.stringify(report[name])}`);
    assert.equal(report.conflict.error?.known, true, "the caller was not told about the conflict");
    if (!published) assert.deepEqual([report.first.ack.accepted, report.duplicate.ack.duplicates], [1, 1]);
    return verifyContract(runId);
  });

  for (const mode of ["unavailable", "drop"]) {
    await subject.check(mode === "drop" ? "retry after a lost answer" : "retry after a 503", async () => {
      const runId = `${subject.projectId}-${mode}`;
      await flakyNetwork(mode, (url) => consumer("contract", runId, { REEPROV_URL: url }));
      // The published SDKs send boundaries without an id, so a lost answer can store one twice.
      return verifyContract(runId, { exact: !(published && mode === "drop") });
    });
  }

  if (!published) {
    await subject.check("0.2 only: handoff and registered checkpoint", async () => {
      const runId = `${subject.projectId}-checkpoint`;
      const report = json(await consumer("checkpoint", runId));
      assert.equal(report.checkpoint.ack?.ok, true, JSON.stringify(report.checkpoint));
      const artifact = await subject.canonical(runId);
      assert.deepEqual(artifact.checkpoints.map((c) => c.checkpoint_id), ["after_triage"]);
      assert.deepEqual(artifact.handoffs.map((h) => [h.from_agent_id, h.to_agent_id]), [["triage", "billing"]]);
    });
  }

  await subject.check("a wrong key is an error when failing closed, silent when failing open", async () => {
    const report = json(await consumer("error", `${subject.projectId}-refused`, { REEPROV_INGEST_KEY: "ree_live_wrong" }));
    assert.deepEqual(report.failClosed.error && [report.failClosed.error.status, report.failClosed.error.known], [401, true]);
    assert.ok("ack" in report.failOpen);
  });

  await subject.refusals((key) => subject.startRun(`${subject.projectId}-refused`, key));
}

async function typescript(subject, tarball) {
  const spec = tarball ?? `@reeprov/client@${NPM_VERSION}`;
  await subject.snippet({ replace: [["npm install @reeprov/client", `npm install --no-audit --no-fund ${spec}`]] });
  const installed = JSON.parse(await readFile(join(subject.dir, "node_modules/@reeprov/client/package.json"), "utf8"));
  subject.versions = { "@reeprov/client": installed.version, source: tarball ? "packed from this repository" : "npm registry" };
  if (!tarball) assert.equal(installed.version, NPM_VERSION);

  await subject.check("documented import compiles under strict TypeScript", async () => {
    const version = async (name) => JSON.parse(await readFile(join(root, `node_modules/${name}/package.json`), "utf8")).version;
    await subject.exec("npm", ["install", "--no-audit", "--no-fund", `typescript@${await version("typescript")}`, `@types/node@${await version("@types/node")}`]);
    await cp(join(examples, "typescript-agent/agent.ts"), join(subject.dir, "agent.ts"));
    await writeFile(join(subject.dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", types: ["node"], outDir: "out", rootDir: "." },
      files: ["agent.ts"],
    }));
    // npm made this directory CommonJS; the example is an ES module.
    const manifest = JSON.parse(await readFile(join(subject.dir, "package.json"), "utf8"));
    await writeFile(join(subject.dir, "package.json"), JSON.stringify({ ...manifest, type: "module" }));
    await subject.exec("npx", ["--no-install", "tsc", "-p", "."]);
  });
  await cp(join(consumers, "sdk-consumer.mjs"), join(subject.dir, "consumer.mjs"));
  await sdkCases(subject, {
    published: !tarball,
    agent: (args) => subject.exec(process.execPath, ["out/agent.js", ...args]),
    consumer: (mode, runId, env) => subject.exec(process.execPath, ["consumer.mjs", mode, runId], env),
  });
}

async function python(subject, wheel) {
  await subject.venv();
  await subject.snippet({ replace: [["pip install reeprov-client", `pip install -q ${wheel ?? `reeprov-client==${PYPI_VERSION}`}`]] });
  const [version, runtime] = JSON.parse(await subject.exec("python", ["-c", "import json,platform,reeprov_client as r; print(json.dumps([r.__version__, platform.python_version()]))"]));
  subject.versions = { "reeprov-client": version, python: runtime, source: wheel ? "wheel built from this repository" : "PyPI" };
  if (!wheel) assert.equal(version, PYPI_VERSION);
  await cp(join(examples, "python-agent/agent.py"), join(subject.dir, "example.py"));
  await cp(join(consumers, "sdk_consumer.py"), join(subject.dir, "consumer.py"));
  await sdkCases(subject, {
    published: !wheel,
    agent: (args) => subject.exec("python", ["example.py", ...args]),
    consumer: (mode, runId, env) => subject.exec("python", ["consumer.py", mode, runId], env),
  });
}

async function buildWheel() {
  const directory = join(work, "python-sdk");
  await cp(join(root, "packages/client-python"), join(directory, "source"), { recursive: true, filter: (path) => !/client-python[\\/](build|dist)|egg-info|__pycache__/.test(path) });
  const env = cleanEnv({});
  const venv = await run(PYTHON, ["-m", "venv", "venv"], { cwd: directory, env });
  assert.equal(venv.code, 0, venv.stderr);
  const built = await run(join(directory, "venv/bin/pip"), ["wheel", "-q", "--no-deps", "-w", "out", "./source"], { cwd: directory, env });
  assert.equal(built.code, 0, built.stderr);
  const { stdout } = await run("ls", ["out"], { cwd: directory, env });
  return join(directory, "out", stdout.trim());
}

async function rest(subject) {
  subject.versions = { client: "curl and Node fetch, no SDK" };
  await subject.snippet();
  await subject.check("example agent: a completed and a failed run", async () => {
    const script = join(examples, "http-agent/ingest.mjs");
    for (const [args, run, tool] of [[[], "completed", "completed"], [["--fail"], "failed", "failed"]]) {
      const artifact = await subject.captured(() => subject.exec(process.execPath, [script, ...args]));
      assert.equal(artifact.execution.status, run);
      assert.deepEqual(toolStates(artifact), { lookup_account: tool });
      assert.deepEqual(artifact.identity.participating_agent_ids, ["connect-http-agent"]);
      assert.equal(artifact.boundaries.length, 2);
    }
  });
  const runId = `${subject.projectId}-contract`;
  const send = (events) => studio.api("POST", "/api/traces/events", { events }, subject.key);
  await subject.check("each event is accepted, recognised as a duplicate, or rejected with a reason", async () => {
    accepted(await subject.startRun(runId));
    const first = event(runId, "e1");
    assert.deepEqual((await send([first])).body.results.map((r) => r.status), ["ACCEPTED"]);
    const mixed = await send([first, event(runId, "e1", { node_id: "changed" }), { event_id: "e2" }, event("no-such-run", "e3")]);
    assert.equal(mixed.status, 207);
    assert.deepEqual(mixed.body.results.map((r) => r.status), ["DUPLICATE", "REJECTED", "REJECTED", "REJECTED"]);
    assert.equal((await studio.api("POST", "/api/traces/events", "{", subject.key)).status, 400);
    assert.equal((await studio.api("POST", "/api/runs/complete", { run_id: runId, summary: "done" }, subject.key)).status, 200);
    const artifact = await subject.canonical(runId);
    assert.equal(artifact.tools.length, 1);
  });
  await subject.check("a scoped key reads nothing and cannot touch another project", async () => {
    assert.equal((await subject.startRun(runId, subject.otherKey, subject.other)).status, 409, "took over a run id");
    const foreign = await studio.api("POST", "/api/traces/events", { events: [event(runId, "e9")] }, subject.otherKey);
    assert.ok(foreign.status >= 400, `wrote to another project's run: ${foreign.status}`);
    for (const path of [`/api/runs?projectId=${subject.projectId}`, `/api/runs/${runId}/canonical`, "/api/projects"]) {
      assert.ok([401, 403].includes((await studio.api("GET", path, undefined, subject.key)).status), path);
    }
    assert.ok([401, 403].includes((await studio.api("DELETE", `/api/projects/${subject.projectId}?confirm=${subject.projectId}`, { confirm: subject.projectId }, subject.key)).status));
  });
  await subject.check("a storage failure is reported, not acknowledged", async () => {
    // Its own server on files: its run directory becomes a file.
    const broken = new StudioServer({ accessKey: "broken-access", store: join(work, "broken") });
    await broken.start();
    try {
      const { rawIngestKey } = await broken.ok("POST", "/api/projects", { id: "broken", name: "b" });
      await rm(join(work, "broken/runs"), { recursive: true, force: true });
      await writeFile(join(work, "broken/runs"), "");
      const start = await broken.api("POST", "/api/runs/start", { run_id: "r", project_id: "broken", project_name: "b", workflow_id: "main", summary: "s" }, rawIngestKey);
      assert.ok(start.status >= 500, `start answered ${start.status}`);
      const imported = await broken.api("POST", "/api/ingest/import", { run_id: "i", workflow_id: "main", events: [event("i", "e1")] }, rawIngestKey);
      assert.ok(imported.status >= 500, `import answered ${imported.status}`);
      return { start: start.status, import: imported.status };
    } finally {
      await broken.kill();
    }
  });
  await subject.refusals((key) => subject.startRun(`${runId}-refused`, key));
}

async function webhook(subject) {
  subject.versions = { client: "curl and Node fetch, no SDK" };
  await subject.snippet();
  await subject.check("example sender", async () => {
    const artifact = await subject.captured(() => subject.exec(process.execPath, [join(examples, "webhook-agent/ingest.mjs")]));
    assert.equal(artifact.execution.status, "completed");
  });
  await subject.check("the same delivery sent ten times at once is stored once", async () => {
    const runId = `${subject.projectId}-redelivery`;
    const deliver = async () => {
      const start = await subject.startRun(runId);
      const sent = await studio.api("POST", "/api/traces/events", { events: [event(runId, `${runId}-1`)] }, subject.key);
      return [start.status, sent.status];
    };
    const results = await Promise.all(Array.from({ length: 10 }, deliver));
    assert.ok(results.flat().every((status) => status < 300), JSON.stringify(results));
    assert.equal((await studio.api("POST", "/api/runs/complete", { run_id: runId, summary: "done" }, subject.key)).status, 200);
    assert.equal((await subject.canonical(runId)).tools.length, 1);
  });
  await subject.refusals((key) => subject.startRun(`${subject.projectId}-refused`, key));
}

const otlpSpan = (n, fields = {}) => ({
  traceId: "ab".repeat(15) + "01", spanId: n.toString(16).padStart(16, "0"), name: `span-${n}`, kind: 1,
  startTimeUnixNano: "1700000000000000000", endTimeUnixNano: "1700000001000000000", attributes: [], ...fields,
});
const otlpBody = (spans) => JSON.stringify({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ spans }] }] });

function verifyOtlp(subject, artifact, agentId) {
  assert.equal(artifact.execution.status, "completed");
  assert.deepEqual(toolStates(artifact), { lookup_account: "completed", page_on_call: "failed" });
  assert.deepEqual(artifact.models.map((m) => m.model_name), ["mock-model"]);
  assert.deepEqual(artifact.identity.participating_agent_ids, [agentId]);
  const rootStep = artifact.trajectory.find((s) => !s.parent_step_id);
  const children = artifact.trajectory.filter((s) => s.parent_step_id === rootStep.step_id && s.node_id !== rootStep.node_id);
  assert.equal(children.length, 3, "model call and tools are not children of the agent span");
  assert.ok(artifact.trajectory.every((s) => Math.abs(Date.now() - Date.parse(s.started_at)) < 600_000), "span times were not kept");
  return assertObservational(subject, artifact);
}

async function otlpNode(subject) {
  await subject.snippet();
  await subject.check("official exporter: JSON, plain and gzip, two traces in one flush", async () => {
    for (const file of ["export.mjs", "package.json", "package-lock.json"]) await cp(join(examples, "otel-node", file), join(subject.dir, "app", file));
    await subject.exec("npm", ["ci", "--no-audit", "--no-fund", "--prefix", "app"]);
    const { dependencies } = JSON.parse(await readFile(join(subject.dir, "app/package.json"), "utf8"));
    subject.versions = dependencies;
    for (const compression of ["none", "gzip"]) {
      const before = new Set(await subject.runIds());
      await subject.exec(process.execPath, ["app/export.mjs"], { OTEL_EXPORTER_OTLP_COMPRESSION: compression });
      const added = await Promise.all((await subject.runIds()).filter((id) => !before.has(id)).map((id) => subject.canonical(id)));
      assert.deepEqual(added.map((a) => a.execution.status).sort(), ["completed", "running"], "an unfinished trace must stay open");
      await verifyOtlp(subject, added.find((a) => a.execution.status === "completed"), "otel-node-agent");
    }
  });
  const post = (body, headers = {}, key = subject.key) => studio.api("POST", "/v1/traces", body, key, headers);
  await subject.check("resent spans change nothing, secrets are redacted, a lost span is counted", async () => {
    const secret = "sk-ant-api03-" + "q".repeat(40);
    const body = otlpBody([otlpSpan(1, { attributes: [{ key: "note", value: { stringValue: secret } }, { key: "reeprov.execution.complete", value: { boolValue: true } }] })]);
    let id;
    const first = await subject.captured(async () => {
      const res = await post(body);
      assert.equal(res.status, 200);
      id = res.body.executions[0].runId;
    });
    assert.ok(!JSON.stringify(first).includes(secret) && !JSON.stringify(await studio.ok("GET", `/api/runs/${id}`)).includes(secret), "a secret was stored");
    assert.equal((await post(gzipSync(body), { "content-encoding": "gzip" })).status, 200);
    assert.deepEqual((await subject.canonical(id)).trajectory, first.trajectory);
    const many = await post(otlpBody(Array.from({ length: 1003 }, (_, n) => otlpSpan(n + 1, { traceId: "cd".repeat(16) }))));
    assert.equal(many.body.partialSuccess?.rejectedSpans, 3);
  });
  await subject.check("invalid payloads are rejected", async () => {
    assert.equal((await post("{")).status, 400);
    assert.equal((await post(new Uint8Array([255, 255, 255]), { "content-type": "application/x-protobuf" })).status, 400);
    assert.ok((await post(otlpBody([otlpSpan(1)]), { "content-type": "text/plain" })).status >= 400);
    assert.equal((await post(new Uint8Array(5 << 20), { "content-type": "application/x-protobuf" })).status, 413);
    assert.equal((await post(otlpBody([otlpSpan(1)]), { "x-reeprov-project-id": subject.other })).status, 403);
  });
  await subject.refusals((key) => post(otlpBody([otlpSpan(7, { traceId: "ef".repeat(16) })]), { "x-reeprov-project-id": subject.projectId }, key));
}

async function otlpPython(subject) {
  await subject.venv();
  await cp(join(examples, "otel-python"), subject.dir, { recursive: true });
  await subject.exec("pip", ["install", "-q", "-r", "requirements.txt"]);
  await recordPip(subject, ["opentelemetry-sdk", "opentelemetry-exporter-otlp-proto-http"]);
  await subject.check("official exporter: protobuf, plain, gzip and deflate", async () => {
    for (const compression of ["none", "gzip", "deflate"]) {
      const artifact = await subject.captured(() => subject.exec("python", ["export.py"], { OTEL_EXPORTER_OTLP_COMPRESSION: compression }));
      await verifyOtlp(subject, artifact, "otel-python-agent");
    }
  });
  await subject.refusals((key) => studio.api("POST", "/v1/traces", otlpBody([otlpSpan(7, { traceId: "ce".repeat(16) })]), key, { "x-reeprov-project-id": subject.projectId }));
}

async function recordPip(subject, names) {
  const installed = JSON.parse(await subject.exec("pip", ["list", "--format", "json", "--disable-pip-version-check"]));
  subject.versions = Object.fromEntries(names.map((name) => [name, installed.find((p) => p.name === name)?.version]));
  subject.versions.python = (await subject.exec("python", ["-c", "import platform; print(platform.python_version())"])).trim();
}

/** A framework adapter's export, imported elsewhere, has to describe the same execution. */
async function importMatches(subject, live, file) {
  const payload = JSON.parse(await readFile(join(subject.dir, file), "utf8"));
  const runId = `${live.identity.run_id}-imported`;
  const res = await studio.api("POST", "/api/ingest/import", { ...payload, run_id: runId }, subject.key);
  accepted(res);
  const imported = await subject.canonical(runId);
  const shape = (artifact) => artifact.trajectory
    // The SDK reports the end of a run as steps of their own; an import has only the final status.
    .filter((s) => s.step_type !== "trigger" && !s.step_id.endsWith("::error") && !/^checkpoint/.test(s.name))
    .map((s) => [s.step_id.slice(artifact.identity.run_id.length), s.step_type, s.node_id, s.status, s.agent_id ?? null, s.parent_step_id?.slice(artifact.identity.run_id.length) ?? null])
    .sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(shape(imported), shape(live));
  assert.equal(imported.execution.status, live.execution.status);
  await assertObservational(subject, imported);
}

const stepsOf = (artifact, type) => artifact.trajectory.filter((s) => s.step_type === type && /(completed|failed)$/.test(s.metadata.original_event_type));

async function framework(subject, { directory, adapter, packages, verify }) {
  await subject.venv();
  await subject.snippet({ replace: [["pip install", "pip install -q"]], files: [`${directory}/${adapter}`, `${directory}/run.py`] });
  await recordPip(subject, ["reeprov-client", ...packages]);
  for (const [name, args] of [["completed run", []], ["failed run", ["--fail"]]]) {
    await subject.check(`${name}, and its export imports as the same execution`, async () => {
      const artifact = await subject.captured(() => subject.exec("python", ["run.py", "--export", "export.json", ...args]));
      assert.equal(artifact.execution.status, args.length ? "failed" : "completed");
      verify(artifact, args.length > 0);
      await assertObservational(subject, artifact);
      await importMatches(subject, artifact, "export.json");
    });
  }
  await subject.check("the agent still runs when Reeprov is unreachable", async () => {
    assert.ok("run_id" in json(await subject.exec("python", ["run.py"], { REEPROV_URL: "http://127.0.0.1:9" })));
  });
}

async function langgraph(subject) {
  await framework(subject, {
    directory: "langgraph-agent", adapter: "reeprov_langgraph.py", packages: ["langgraph", "langchain-core"],
    verify(artifact, failed) {
      const branch = failed ? "escalate" : "lookup";
      assert.deepEqual(toolStates(artifact), failed ? { page_on_call: "failed" } : { lookup_account: "completed" });
      const nodes = stepsOf(artifact, "node").map((s) => s.node_id);
      assert.deepEqual(nodes.filter((n) => ["classify", "lookup", "escalate"].includes(n)), ["classify", branch], "only the taken branch");
      assert.equal(artifact.models.length, 1);
      const byId = new Map(artifact.trajectory.map((s) => [s.step_id, s]));
      const up = (step) => byId.get(step.parent_step_id);
      const tool = artifact.trajectory.find((s) => s.metadata.original_event_type === "tool_call_started");
      assert.deepEqual([up(tool).node_id, up(up(tool)).node_id], [branch, "LangGraph"]);
      assert.equal(artifact.checkpoint_observations.length, 1);
      assert.equal(artifact.checkpoint_observations[0].restorable, false);
    },
  });
  await subject.refusals((key) => subject.startRun(`${subject.projectId}-refused`, key));
}

async function openaiAgents(subject) {
  await framework(subject, {
    directory: "openai-agents-sdk", adapter: "reeprov_openai_agents.py", packages: ["openai-agents"],
    verify(artifact, failed) {
      const tools = artifact.tools.map((t) => [t.tool_name, t.status, t.agent_id]);
      if (failed) {
        assert.deepEqual(tools, [["lookup_account", "completed", "Triage"], ["lookup_account", "completed", "Triage"]]);
        return;
      }
      assert.deepEqual(tools, [["lookup_account", "failed", "Triage"], ["lookup_account", "completed", "Triage"]]);
      assert.deepEqual(artifact.handoffs.map((h) => [h.from_agent_id, h.to_agent_id, h.attribution_status]), [["Triage", "Billing", "resolved"]]);
      assert.deepEqual([...artifact.identity.participating_agent_ids].sort(), ["Billing", "Triage"]);
    },
  });
  await subject.check("nested agents: attribution, and an inner failure the outer agent survives", async () => {
    await cp(join(consumers, "openai_nested.py"), join(subject.dir, "nested.py"));
    const artifact = await subject.captured(() => subject.exec("python", ["nested.py"]));
    assert.equal(artifact.execution.status, "completed");
    const who = Object.fromEntries(artifact.tools.map((t) => [t.tool_name, t.agent_id]));
    assert.deepEqual(who, { ask_researcher: "Lead", lookup_account: "Researcher", ask_broken: "Lead" });
    const agents = stepsOf(artifact, "node").filter((s) => s.metadata.span_type === "agent").map((s) => [s.node_id, s.status]);
    assert.deepEqual(agents.sort(), [["Broken", "failed"], ["Lead", "completed"], ["Researcher", "completed"]]);
  });
  await subject.refusals((key) => subject.startRun(`${subject.projectId}-refused`, key));
}

async function offlineImport(subject) {
  subject.versions = { client: "curl and Node fetch, no SDK" };
  await subject.snippet();
  const send = (body, headers = {}, key = subject.key) => studio.api("POST", "/api/ingest/import", body, key, headers);
  await subject.check("OTLP sample, and a run artifact exported by this server", async () => {
    const sample = await readFile(join(examples, "artifact-import/sample-otlp.json"), "utf8");
    await subject.captured(async () => accepted(await send(sample)));
    const [source] = subject.runs;
    const artifact = await subject.canonical(source);
    const roundTrip = await send(artifact);
    accepted(roundTrip);
    const imported = await subject.canonical(roundTrip.body.run_id);
    assert.deepEqual(toolStates(imported), toolStates(artifact));
    await assertObservational(subject, imported);
    assert.equal(imported.provenance.metadata.imported, true);
  });
  const sample = (runId, extra = {}) => ({ run_id: runId, workflow_id: "main", events: [event(runId, "e1")], ...extra });
  await subject.check("a repeated import is refused and changes nothing", async () => {
    const runId = `${subject.projectId}-twice`;
    accepted(await send(sample(runId)));
    const before = await subject.canonical(runId);
    const again = await send({ ...sample(runId), events: [event(runId, "e2")] });
    assert.deepEqual([again.status, again.body.code], [409, "duplicate_import"]);
    assert.deepEqual((await subject.canonical(runId)).trajectory, before.trajectory);
  });
  await subject.check("invalid, oversized and foreign imports are rejected, content is never executed", async () => {
    const marker = join(work, "executed");
    const hostile = `$(touch ${marker}); require("fs").writeFileSync(${JSON.stringify(marker)}, "")`;
    const runId = `${subject.projectId}-hostile`;
    accepted(await send(sample(runId, { events: [event(runId, "e1", { node_id: hostile, input_summary: hostile })] })));
    await subject.canonical(runId);
    await assert.rejects(stat(marker), "imported content was executed");
    for (const [name, body, headers, status] of [
      ["malformed", "{", {}, 400], ["unknown format", { hello: 1 }, {}, 400], ["not JSON", "PK\u0003\u0004", { "content-type": "application/zip" }, 400],
      ["oversized", sample("big", { pad: "é".repeat(1.1 * 1024 * 1024) }), {}, 413], ["foreign", sample("foreign"), { "x-reeprov-project-id": subject.other }, 403],
    ]) assert.equal((await send(body, headers)).status, status, name);
  });
  await subject.refusals((key) => send(sample(`${subject.projectId}-refused`), { "x-reeprov-project-id": subject.projectId }, key));
}

/** Matrix row → onboarding method it proves. */
const ROWS = {
  "typescript-published": ["typescript", (s) => typescript(s)],
  "typescript-repository": ["typescript", async (s) => typescript(s, await packTypescriptSdk(join(work, "ts-sdk")))],
  "python-published": ["python", (s) => python(s)],
  "python-repository": ["python", async (s) => python(s, await buildWheel())],
  rest: ["rest", rest],
  "otlp-node": ["otlp", otlpNode],
  "otlp-python": ["otlp", otlpPython],
  langgraph: ["langgraph", langgraph],
  "openai-agents": ["openai-agents", openaiAgents],
  webhook: ["webhook", webhook],
  "offline-import": ["offline-import", offlineImport],
};

async function main() {
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : Object.keys(ROWS);
  assert.deepEqual(only.filter((id) => !ROWS[id]), [], "unknown method");
  const offered = CONNECT_METHODS.filter(methodSelectableForOnboarding).map((m) => m.id);
  assert.deepEqual(offered.filter((id) => !Object.values(ROWS).some(([method]) => method === id)), [], "onboarding offers a method that nothing qualifies");

  await studio.start();
  const subjects = only.map((id) => new Subject(id, ROWS[id][0]));
  const failures = [];
  const guarded = async (subject, body) => {
    try {
      await body();
    } catch (error) {
      failures.push(subject.id);
      subject.checks.push({ check: "failed", result: "fail", detail: [error.stack ?? error, error.cause && `Cause: ${error.cause.code ?? ""} ${error.cause.stack ?? error.cause}`].filter(Boolean).join("\n").slice(0, 4000) });
    }
  };
  // Two at a time: installs and agents share the machine with the server.
  const queue = [...subjects];
  await Promise.all([0, 1].map(async () => {
    for (let subject = queue.shift(); subject; subject = queue.shift()) {
      const current = subject;
      await guarded(current, async () => {
        await current.setup();
        await ROWS[current.id][1](current);
      });
      console.log(`${failures.includes(current.id) ? "FAIL" : "ok  "} ${current.id} ${JSON.stringify(current.versions)}`);
      for (const c of current.checks) console.log(`     ${c.result === "pass" ? "ok" : "FAIL"} ${c.check}${c.result === "pass" ? "" : `\n${c.detail}`}`);
    }
  }));

  const read = async (subject) => Promise.all([...subject.runs].map((id) => studio.ok("GET", `/api/runs/${encodeURIComponent(id)}/canonical`)));
  const before = new Map(await Promise.all(subjects.map(async (s) => [s, await read(s)])));
  await studio.kill();
  await studio.start();
  for (const subject of subjects) {
    await guarded(subject, () => subject.check("every captured run is unchanged after the server was killed and restarted", async () => {
      assert.ok(subject.runs.size > 0);
      assert.deepEqual(await read(subject), before.get(subject));
      return { runs: subject.runs.size };
    }));
  }

  const failed = [...new Set(failures)];
  if (process.env.CONNECTIVITY_EVIDENCE) {
    const commit = await run("git", ["rev-parse", "HEAD"], { cwd: root, env: process.env });
    await writeFile(process.env.CONNECTIVITY_EVIDENCE, `${JSON.stringify({
      commit: commit.stdout.trim(), platform: process.platform, node: process.version, storage: databaseUrl ? "postgres" : "files",
      result: failed.length ? "fail" : "pass",
      methods: subjects.map(({ id, connect, versions, checks }) => ({ id, onboarding_method: connect, versions, result: failed.includes(id) ? "fail" : "pass", checks })),
    }, null, 2)}\n`);
  }
  console.log(failed.length ? `Failed: ${failed.join(", ")}` : `${subjects.length} methods qualified, ${subjects.reduce((n, s) => n + s.checks.length, 0)} checks`);
  process.exitCode = failed.length ? 1 : 0;
}

try {
  await main();
} finally {
  await studio.kill();
  if (!process.env.CONNECTIVITY_KEEP) await rm(work, { recursive: true, force: true });
}
