import { mkdtemp, rm } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileRunStore } from "@/lib/runs/runStore";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { computeCaptureReadiness } from "@/lib/projects/captureReadiness";
import { capabilitiesFromReadiness } from "@/lib/studio/capabilityProfile";
import { ProjectStore } from "@/lib/projects/projectStore";
import { listenOtlpReceiver } from "./httpOtlpServer";

const exampleDir = join(process.cwd(), "examples/connect/otel-node");
const pythonExample = join(process.cwd(), "examples/connect/otel-python/export.py");

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s19-otel-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "otel-ingest";
  process.env["REEPROV_INGEST_KEY"] = "otel-ingest";
  try {
    await ProjectStore.createProject({ id: "otel-node", name: "OTLP Node" });
  } catch { /* exists */ }
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("official OpenTelemetry exporters", () => {
  it("persists parent/child GenAI traces from the Node OTLP/HTTP exporter", async () => {
    const install = spawnSync("npm", ["install", "--omit=dev"], { cwd: exampleDir, encoding: "utf8" });
    expect(install.status, install.stderr).toBe(0);

    const server = await listenOtlpReceiver();
    try {
      const child = spawn(process.execPath, ["export.mjs"], {
        cwd: exampleDir,
        env: {
          ...process.env,
          REEPROV_URL: server.url,
          REEPROV_INGEST_KEY: "otel-ingest",
          REEPROV_PROJECT_ID: "otel-node",
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => { stdout += String(d); });
      child.stderr.on("data", (d) => { stderr += String(d); });
      const status = await new Promise<number>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
      });
      expect(status, stderr + stdout).toBe(0);

      const runs = await fileRunStore.listRuns({ projectId: "otel-node", limit: 20 });
      expect(runs.length).toBeGreaterThanOrEqual(2);
      const artifacts = await Promise.all(runs.map((r) => getCanonicalRun(r.run_id)));
      const stored = artifacts.filter(Boolean);
      expect(stored.some((a) => (a?.observability.model_calls_count ?? 0) > 0)).toBe(true);
      expect(stored.some((a) => a?.provenance.metadata?.["execution_completeness"] === "partial")).toBe(true);
      const events = await Promise.all(runs.map((r) => fileRunStore.getRun(r.run_id)));
      expect(events.some((e) => e?.traceEvents.some((ev) => ev.metadata?.["source_parent_span_id"]))).toBe(true);
      expect(events.some((e) => e?.traceEvents.some((ev) => ev.event_type === "model_call_completed"))).toBe(true);
      const caps = capabilitiesFromReadiness(await computeCaptureReadiness(stored[0]!));
      expect(caps.find((c) => c.id === "replay")?.state).not.toBe("verified");
    } finally {
      await server.close();
    }
  }, 60_000);

  it("runs the Python official exporter when opentelemetry is installed", async () => {
    const probe = spawnSync("python3", ["-c", "from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter"], { encoding: "utf8" });
    if (probe.status !== 0) {
      expect(probe.status).not.toBe(0);
      return;
    }
    try {
      await ProjectStore.createProject({ id: "otel-python", name: "OTLP Python" });
    } catch { /* exists */ }
    const server = await listenOtlpReceiver();
    try {
      const run = spawnSync("python3", [pythonExample], {
        encoding: "utf8",
        env: {
          ...process.env,
          REEPROV_URL: server.url,
          REEPROV_INGEST_KEY: "otel-ingest",
          REEPROV_PROJECT_ID: "otel-python",
        },
      });
      expect(run.status, run.stderr).toBe(0);
      const listed = await fileRunStore.listRuns({ projectId: "otel-python", limit: 10 });
      expect(listed.length).toBeGreaterThanOrEqual(1);
    } finally {
      await server.close();
    }
  }, 30_000);
});
