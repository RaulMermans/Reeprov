#!/usr/bin/env node
/**
 * Real three-agent qualification against a running Studio.
 * Evidence must travel through HTTP ingest. Does not seed run records.
 */
import { spawn, execFileSync } from "node:child_process";
import { writeFile, rm } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { setTimeout } from "node:timers";
import { createServer } from "node:net";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const requestedPort = process.env.QUALIFY_PORT ? Number(process.env.QUALIFY_PORT) : undefined;
let port = requestedPort ?? 3020;
let base = process.env.QUALIFY_BASE_URL ?? `http://127.0.0.1:${port}`;
// The Sprint 15.1 evidence file is history: write to it only when asked to.
const evidencePath = process.env.QUALIFY_EVIDENCE ?? join(tmpdir(), "reeprov-three-agents.json");
const skipServer = Boolean(process.env.QUALIFY_BASE_URL);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const chosen = typeof address === "object" && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(chosen)));
    });
    server.on("error", reject);
  });
}

function run(cmd, args, opts = {}) {
  const result = spawn(cmd, args, {
    cwd: opts.cwd ?? root,
    env: { ...process.env, ...opts.env },
    stdio: opts.stdio ?? ["ignore", "pipe", "pipe"],
    // Its own process group: npx starts the server as a child that must stop too.
    detached: true,
  });
  return result;
}

function runSync(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: opts.cwd ?? root,
    env: { ...process.env, ...opts.env },
    encoding: "utf8",
    stdio: opts.capture === false ? "inherit" : "pipe",
  });
}

async function waitHealth(url, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await globalThis.fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Studio was not ready at ${url}`);
}

async function jsonFetch(path, opts = {}) {
  const res = await globalThis.fetch(`${base}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      ...(opts.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function spawnAndCollect(cmd, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

async function createProject(id, name) {
  const res = await jsonFetch("/api/projects", {
    method: "POST",
    body: JSON.stringify({ id, name, language: id.includes("python") ? "python" : id.includes("typescript") ? "typescript" : "other" }),
  });
  if (res.status !== 201) {
    throw new Error(`create ${id} failed ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

async function inspectRun(projectId, runId) {
  const list = await jsonFetch(`/api/runs?projectId=${encodeURIComponent(projectId)}&limit=20`);
  const match = (list.body.runs ?? []).find((r) => r.run_id === runId);
  const canonical = await jsonFetch(`/api/runs/${encodeURIComponent(runId)}/canonical`);
  const readiness = await jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/readiness`);
  const caps = readiness.body?.readiness;
  return {
    listed: Boolean(match),
    project_id: match?.project_id ?? canonical.body?.identity?.project_id,
    status: match?.status ?? canonical.body?.execution?.status,
    canonical_ok: canonical.status < 300 && canonical.body?.identity?.run_id === runId,
    accepted_events: canonical.body?.observability?.trace_event_count ?? match?.trace_event_count,
    boundaries: (canonical.body?.boundaries ?? []).map((b) => b.boundary_type || b.name).filter(Boolean),
    replay_projection: caps?.replayProjection?.projectedMode,
    has_comparable_baseline: Boolean(caps?.hasComparableBaseline),
  };
}

async function main() {
  const storeDir = mkdtempSync(join(tmpdir(), "reeprov-qualify-"));
  const workDir = mkdtempSync(join(tmpdir(), "reeprov-qualify-work-"));
  let server;
  const evidence = {
    started_at: new Date().toISOString(),
    studio_url: base,
    integrations: {},
    packaging: {},
    notes: [
      "Local package artifacts, not public npm/PyPI registries.",
      "No paid model APIs.",
      "Runs are created only via HTTP ingest.",
    ],
  };

  try {
    if (!skipServer) {
      port = requestedPort ?? await freePort();
      base = `http://127.0.0.1:${port}`;
      evidence.studio_url = base;
      server = run("npx", ["next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
        env: {
          PORT: String(port),
          REEPROV_STORE_DIR: storeDir,
        },
      });
      server.stderr.on("data", (d) => {
        const text = d.toString();
        if (process.env.QUALIFY_VERBOSE) process.stderr.write(text);
      });
    }
    await waitHealth(base);

    const stamp = Date.now().toString(36);
    const pyProj = await createProject(`qualify-python-${stamp}`, "Qualify Python");
    const tsProj = await createProject(`qualify-typescript-${stamp}`, "Qualify TypeScript");
    const httpProj = await createProject(`qualify-http-${stamp}`, "Qualify REST");

    evidence.packaging.python = (() => {
      const venv = join(workDir, "pyvenv");
      runSync("python3", ["-m", "venv", venv]);
      const pip = join(venv, "bin", "pip");
      const py = join(venv, "bin", "python");
      runSync(pip, ["install", "--upgrade", "pip", "build"]);
      runSync(py, ["-m", "build"], { cwd: join(root, "packages/client-python") });
      const dist = join(root, "packages/client-python/dist");
      const wheel = runSync("bash", ["-lc", `ls "${dist}"/*.whl | tail -n 1`]).trim();
      runSync(pip, ["install", wheel]);
      const agent = join(workDir, "python_agent.py");
      const src = [
        "from reeprov_client import ReeprovClient",
        "import os, sys",
        "fail = '--fail' in sys.argv",
        "c = ReeprovClient(url=os.environ['REEPROV_URL'], ingest_key=os.environ['REEPROV_INGEST_KEY'], project_id=os.environ['REEPROV_PROJECT_ID'], workflow_id='main', fail_open=False)",
        "rid = c.start_run(summary='outage' if fail else 'reset', agent_id='qualify-python-agent')",
        "c.tool_call_completed(run_id=rid, tool_name='lookup_account', arguments={'account':'a'}, output={'active': not fail}, permission_class='read_only')",
        "c.model_call_completed(run_id=rid, model='mock-classifier', provider='local-mock', prompt='t', response={'decision': 'x'})",
        "if fail:",
        "    c.fail_run(run_id=rid, error_summary='account lookup failed')",
        "    print(rid); raise SystemExit(0)",
        "c.complete_run(run_id=rid, summary='Resolved locally', output={'ok': True})",
        "print(rid)",
      ].join("\n");
      return { venv, py, agent, wheel, src };
    })();
    await writeFile(evidence.packaging.python.agent, evidence.packaging.python.src);

    const pyEnv = {
      REEPROV_URL: base,
      REEPROV_INGEST_KEY: pyProj.rawIngestKey,
      REEPROV_PROJECT_ID: pyProj.project.id,
    };
    const pyOk = await spawnAndCollect(evidence.packaging.python.py, [evidence.packaging.python.agent], pyEnv);
    const pyFail = await spawnAndCollect(evidence.packaging.python.py, [evidence.packaging.python.agent, "--fail"], pyEnv);
    if (pyOk.code !== 0) throw new Error(`python success agent failed: ${pyOk.stderr || pyOk.stdout}`);
    const pyRunId = pyOk.stdout.split("\n").filter(Boolean).at(-1);
    const pyFailId = pyFail.stdout.split("\n").filter(Boolean).at(-1);
    const pyInspect = await inspectRun(pyProj.project.id, pyRunId);
    const pyFailInspect = await inspectRun(pyProj.project.id, pyFailId);
    if (!pyInspect.listed || pyInspect.project_id !== pyProj.project.id || !pyInspect.canonical_ok) {
      throw new Error(`python evidence missing: ${JSON.stringify(pyInspect)}`);
    }
    evidence.packaging.python = {
      install: "local wheel (not PyPI)",
      wheel: evidence.packaging.python.wheel.split("/").pop(),
    };
    evidence.integrations.python = {
      method: "python_sdk",
      sdk: "reeprov-client 0.2.0b1 (local wheel, not PyPI)",
      project_id: pyProj.project.id,
      execution_ids: [pyRunId, pyFailId],
      accepted_event_count: pyInspect.accepted_events,
      canonical_status: pyInspect.status,
      failed_status: pyFailInspect.status,
      boundaries: pyInspect.boundaries,
      evidence_available: pyInspect.canonical_ok,
      inspect: pyInspect,
    };

    evidence.packaging.typescript = (() => {
      runSync("npm", ["install", "--no-package-lock"], { cwd: join(root, "packages/client-typescript") });
      runSync("npm", ["run", "build"], { cwd: join(root, "packages/client-typescript") });
      runSync("npm", ["pack"], { cwd: join(root, "packages/client-typescript") });
      const tarball = runSync("bash", ["-lc", `ls "${join(root, "packages/client-typescript")}"/reeprov-client-*.tgz | tail -n 1`]).trim();
      const app = join(workDir, "ts-app");
      runSync("mkdir", ["-p", app]);
      runSync("npm", ["init", "-y"], { cwd: app });
      runSync("npm", ["install", tarball], { cwd: app });
      return { tarball, app };
    })();
    const tsAgent = join(evidence.packaging.typescript.app, "agent.mjs");
    await writeFile(tsAgent, `
import { ReeprovClient } from "@reeprov/client";
const fail = process.argv.includes("--fail");
const c = new ReeprovClient({
  url: process.env.REEPROV_URL,
  ingestKey: process.env.REEPROV_INGEST_KEY,
  projectId: process.env.REEPROV_PROJECT_ID,
  workflowId: "main",
  failOpen: false,
});
const started = await c.startRun({ summary: fail ? "outage" : "reset", agent_id: "qualify-typescript-agent" });
await c.toolCallCompleted({ run_id: started.run_id, tool_name: "lookup_account", arguments: { account: "a" }, output: { active: !fail }, permission_class: "read_only" });
await c.modelCallCompleted({ run_id: started.run_id, model: "mock-classifier", provider: "local-mock", prompt: "t", response: { decision: "x" } });
if (fail) {
  await c.failRun({ run_id: started.run_id, error_summary: "account lookup failed" });
  console.log(started.run_id);
  process.exit(0);
}
await c.completeRun({ run_id: started.run_id, summary: "Resolved locally", output: { ok: true } });
console.log(started.run_id);
`);
    const tsEnv = {
      REEPROV_URL: base,
      REEPROV_INGEST_KEY: tsProj.rawIngestKey,
      REEPROV_PROJECT_ID: tsProj.project.id,
    };
    const tsOk = await spawnAndCollect("node", [tsAgent], tsEnv);
    const tsFail = await spawnAndCollect("node", [tsAgent, "--fail"], tsEnv);
    if (tsOk.code !== 0) throw new Error(`typescript success agent failed: ${tsOk.stderr || tsOk.stdout}`);
    const tsRunId = tsOk.stdout.split("\n").filter(Boolean).at(-1);
    const tsFailId = tsFail.stdout.split("\n").filter(Boolean).at(-1);
    const tsInspect = await inspectRun(tsProj.project.id, tsRunId);
    if (!tsInspect.listed || tsInspect.project_id !== tsProj.project.id || !tsInspect.canonical_ok) {
      throw new Error(`typescript evidence missing: ${JSON.stringify({ tsInspect, stdout: tsOk.stdout, stderr: tsOk.stderr })}`);
    }
    evidence.packaging.typescript = {
      install: "local tarball (not npm registry)",
      tarball: evidence.packaging.typescript.tarball.split("/").pop(),
    };
    evidence.integrations.typescript = {
      method: "typescript_sdk",
      sdk: "@reeprov/client 0.2.0-beta.1 (local tarball, not npm registry)",
      project_id: tsProj.project.id,
      execution_ids: [tsRunId, tsFailId],
      accepted_event_count: tsInspect.accepted_events,
      canonical_status: tsInspect.status,
      evidence_available: tsInspect.canonical_ok,
      inspect: tsInspect,
    };

    const httpEnv = {
      REEPROV_URL: base,
      REEPROV_INGEST_KEY: httpProj.rawIngestKey,
      REEPROV_PROJECT_ID: httpProj.project.id,
    };
    const httpOk = await spawnAndCollect("node", [join(root, "examples/connect/http-agent/ingest.mjs")], httpEnv);
    const httpFail = await spawnAndCollect("node", [join(root, "examples/connect/http-agent/ingest.mjs"), "--fail"], httpEnv);
    if (httpOk.code !== 0) throw new Error(`rest success agent failed: ${httpOk.stderr || httpOk.stdout}`);
    const httpRunId = httpOk.stdout.split("\n").filter(Boolean).at(-1);
    const httpFailId = httpFail.stdout.split("\n").filter(Boolean).at(-1);
    const httpInspect = await inspectRun(httpProj.project.id, httpRunId);
    if (!httpInspect.listed || httpInspect.project_id !== httpProj.project.id || !httpInspect.canonical_ok) {
      throw new Error(`rest evidence missing: ${JSON.stringify(httpInspect)}`);
    }
    evidence.integrations.rest = {
      method: "rest",
      sdk: "HTTP fetch, no Reeprov SDK",
      project_id: httpProj.project.id,
      execution_ids: [httpRunId, httpFailId],
      accepted_event_count: httpInspect.accepted_events,
      canonical_status: httpInspect.status,
      evidence_available: httpInspect.canonical_ok,
      inspect: httpInspect,
    };

    const leaked = JSON.stringify(evidence);
    if (leaked.includes(pyProj.rawIngestKey) || leaked.includes(tsProj.rawIngestKey) || leaked.includes(httpProj.rawIngestKey)) {
      throw new Error("qualification evidence would leak ingest keys");
    }

    evidence.finished_at = new Date().toISOString();
    evidence.result = "pass";
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(`qualification pass: ${evidencePath}`);
    console.log(JSON.stringify({
      python: evidence.integrations.python.execution_ids,
      typescript: evidence.integrations.typescript.execution_ids,
      rest: evidence.integrations.rest.execution_ids,
    }, null, 2));
  } catch (error) {
    evidence.result = "fail";
    evidence.error = String(error);
    evidence.finished_at = new Date().toISOString();
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`).catch(() => undefined);
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (server) {
      try {
        process.kill(-server.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
  process.exit(process.exitCode ?? 0);
}

await main();
