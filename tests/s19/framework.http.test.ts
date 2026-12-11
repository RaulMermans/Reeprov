import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileRunStore } from "@/lib/runs/runStore";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { ProjectStore } from "@/lib/projects/projectStore";
import { listenIngestHttp } from "./httpIngestServer";

const PY = existsSync("/tmp/reeprov-s19-py/bin/python") ? "/tmp/reeprov-s19-py/bin/python" : "python3";
const KEY = "s19-framework-ingest";

function runPy(script: string, args: string[], extra: Record<string, string | undefined> = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(PY, [script, ...args], { cwd: process.cwd(), env: { ...process.env, ...extra } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function pythonHas(mod: string) {
  const probe = await runPy("-c", [`import ${mod}`], {});
  return probe.code === 0;
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s19-fw-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = KEY;
  process.env["REEPROV_INGEST_KEY"] = KEY;
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("framework HTTP qualification", () => {
  it("captures a real LangGraph StateGraph over HTTP", async () => {
    if (!(await pythonHas("langgraph"))) {
      if (existsSync("/tmp/reeprov-s19-py/bin/python")) throw new Error("langgraph missing from s19 venv");
      return;
    }
    try { await ProjectStore.createProject({ id: "langgraph-agent", name: "LangGraph example" }); } catch { /* exists */ }
    const server = await listenIngestHttp();
    try {
      const result = await runPy("examples/connect/langgraph-agent/run.py", [], {
        REEPROV_URL: server.url,
        REEPROV_INGEST_KEY: KEY,
        REEPROV_PROJECT_ID: "langgraph-agent",
        REEPROV_FAIL_OPEN: "false",
      });
      expect(result.code, result.stderr + result.stdout).toBe(0);
      const payload = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as { run_id?: string; ok?: boolean };
      expect(payload.ok).toBe(true);
      expect(payload.run_id).toBeTruthy();
      const stored = await fileRunStore.getRun(payload.run_id!);
      expect(stored?.runRecord.project_id).toBe("langgraph-agent");
      expect(stored?.traceEvents.length).toBeGreaterThan(0);
      const canonical = await getCanonicalRun(payload.run_id!);
      expect(canonical?.identity.run_id).toBe(payload.run_id);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("captures an OpenAI Agents Runner over HTTP", async () => {
    if (!(await pythonHas("agents"))) {
      if (existsSync("/tmp/reeprov-s19-py/bin/python")) throw new Error("agents missing from s19 venv");
      return;
    }
    try { await ProjectStore.createProject({ id: "openai-agents-example", name: "OpenAI Agents example" }); } catch { /* exists */ }
    const server = await listenIngestHttp();
    try {
      const result = await runPy("examples/connect/openai-agents-sdk/run.py", [], {
        REEPROV_URL: server.url,
        REEPROV_INGEST_KEY: KEY,
        REEPROV_PROJECT_ID: "openai-agents-example",
        REEPROV_FAIL_OPEN: "false",
      });
      expect(result.code, result.stderr + result.stdout).toBe(0);
      const payload = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as { run_id?: string; mode?: string; ok?: boolean };
      expect(payload.ok).toBe(true);
      expect(payload.mode).toBe("openai-agents-sdk");
      expect(payload.run_id).toBeTruthy();
      const stored = await fileRunStore.getRun(payload.run_id!);
      expect(stored?.runRecord.project_id).toBe("openai-agents-example");
    } finally {
      await server.close();
    }
  }, 60_000);

  it("exports traces with the official Python OTLP exporter", async () => {
    if (!(await pythonHas("opentelemetry.exporter.otlp.proto.http.trace_exporter"))) return;
    try { await ProjectStore.createProject({ id: "otel-python", name: "OTLP Python" }); } catch { /* exists */ }
    const server = await listenIngestHttp();
    try {
      const result = await runPy("examples/connect/otel-python/export.py", [], {
        REEPROV_URL: server.url,
        REEPROV_INGEST_KEY: KEY,
        REEPROV_PROJECT_ID: "otel-python",
      });
      expect(result.code, result.stderr + result.stdout).toBe(0);
      const listed = await fileRunStore.listRuns({ projectId: "otel-python", limit: 10 });
      expect(listed.length).toBeGreaterThanOrEqual(1);
    } finally {
      await server.close();
    }
  }, 60_000);
});
