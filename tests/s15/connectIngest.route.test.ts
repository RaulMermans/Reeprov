import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as startRun } from "@/app/api/runs/start/route";
import { POST as completeRun } from "@/app/api/runs/complete/route";
import { POST as failRun } from "@/app/api/runs/fail/route";
import { POST as ingestBoundaries } from "@/app/api/traces/boundaries/route";
import { POST as ingestEvents } from "@/app/api/traces/events/route";
import { fileIntegrationStore } from "@/lib/integrations/integrationStore";
import { fileRunStore } from "@/lib/runs/runStore";
import { computeCaptureReadiness } from "@/lib/projects/captureReadiness";
import { capabilitiesFromReadiness } from "@/lib/studio/capabilityProfile";
import { getCanonicalRun } from "@/lib/core/capture/persistence";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s15-connect-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "shared-ingest";
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_INGEST_KEY"] = originalIngest;
  process.env["AGENTPULSE_ACCESS_KEY"] = originalAccess;
  await rm(tmpDir, { recursive: true, force: true });
});

function req(path: string, body: unknown, key: string) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-reeprov-key": key },
    body: JSON.stringify(body),
  });
}

describe("Sprint 15 real ingest paths", () => {
  it("persists a REST success run and a limited capability profile", async () => {
    const start = await startRun(req("/api/runs/start", {
      run_id: "http-success-1",
      project_id: "connect-http-agent",
      project_name: "HTTP",
      workflow_id: "main",
      summary: "Reset password",
    }, "shared-ingest"));
    expect(start.status).toBe(201);
    const bounds = await ingestBoundaries(req("/api/traces/boundaries", {
      boundaries: [{
        runId: "http-success-1",
        boundaryType: "tool_call",
        name: "lookup_account",
        input: { account: "acct-1" },
        output: { active: true },
        declaredSideEffectClass: "read_only",
      }],
    }, "shared-ingest"));
    expect(bounds.status).toBeLessThan(300);
    const done = await completeRun(req("/api/runs/complete", {
      run_id: "http-success-1",
      summary: "Resolved locally",
    }, "shared-ingest"));
    expect(done.status).toBeLessThan(300);

    const stored = await fileRunStore.getRun("http-success-1");
    expect(stored?.runRecord.project_id).toBe("connect-http-agent");
    const artifact = await getCanonicalRun("http-success-1");
    const report = await computeCaptureReadiness(artifact);
    const caps = capabilitiesFromReadiness(report);
    expect(caps.find((c) => c.id === "observation")?.state).not.toBe("not_configured");
    expect(caps.find((c) => c.id === "restore")?.state).not.toBe("available");
    expect(caps.find((c) => c.id === "replay")?.state).not.toBe("verified");
  });

  it("rejects a project-scoped key used against another project", async () => {
    const integ = await fileIntegrationStore.createIntegration({
      projectId: "project-a",
      projectName: "A",
    });
    const { rawKey } = (await fileIntegrationStore.generateIngestKey(integ.integrationId))!;
    const res = await startRun(req("/api/runs/start", {
      project_id: "project-b",
      project_name: "B",
      workflow_id: "main",
      summary: "cross",
    }, rawKey));
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("rejects malformed events with an actionable diagnostic category", async () => {
    const start = await startRun(req("/api/runs/start", {
      project_id: "schema-proj",
      project_name: "S",
      workflow_id: "main",
      summary: "schema",
    }, "shared-ingest"));
    const { run_id } = await start.json() as { run_id: string };
    const bad = await ingestEvents(req("/api/traces/events", {
      events: [{ event_id: "e1", run_id, workflow_id: "main", timestamp: "not-a-date" }],
    }, "shared-ingest"));
    const body = await bad.json() as { rejected?: number; errors?: unknown[] };
    expect((body.rejected ?? 0) > 0 || bad.status >= 400).toBe(true);
  });

  it("duplicate event ids do not corrupt the run", async () => {
    const start = await startRun(req("/api/runs/start", {
      project_id: "dup-proj",
      project_name: "D",
      workflow_id: "main",
      summary: "dup",
    }, "shared-ingest"));
    const { run_id } = await start.json() as { run_id: string };
    const event = {
      event_id: `${run_id}::model::1`,
      run_id,
      workflow_id: "main",
      timestamp: new Date().toISOString(),
      event_type: "model_call_completed",
      status: "completed",
    };
    const first = await ingestEvents(req("/api/traces/events", { events: [event] }, "shared-ingest"));
    const second = await ingestEvents(req("/api/traces/events", { events: [event] }, "shared-ingest"));
    expect(first.status).toBeLessThan(300);
    expect(second.status).toBeLessThan(300);
    const run = await fileRunStore.getRun(run_id);
    const copies = run?.traceEvents.filter((e) => e.event_id === event.event_id) ?? [];
    expect(copies.length).toBe(1);
  });

  it("invalid ingest credentials are rejected", async () => {
    const res = await startRun(req("/api/runs/start", {
      project_id: "x",
      project_name: "x",
      workflow_id: "main",
      summary: "nope",
    }, "ree_live_wrong"));
    expect(res.status).toBe(401);
  });

  it("does not mark trace-only capture as replayable or regression-ready", async () => {
    const start = await startRun(req("/api/runs/start", {
      run_id: "trace-only-1",
      project_id: "trace-only",
      project_name: "Trace",
      workflow_id: "main",
      summary: "trace",
    }, "shared-ingest"));
    expect(start.status).toBe(201);
    await completeRun(req("/api/runs/complete", { run_id: "trace-only-1", summary: "done" }, "shared-ingest"));
    const artifact = await getCanonicalRun("trace-only-1");
    const report = await computeCaptureReadiness(artifact);
    const caps = capabilitiesFromReadiness(report);
    expect(caps.find((c) => c.id === "replay")?.state).not.toBe("verified");
    expect(caps.find((c) => c.id === "replay")?.state).not.toBe("available");
    expect(caps.find((c) => c.id === "regression")?.state).not.toBe("available");
    expect(caps.find((c) => c.id === "checkpoints")?.state).not.toBe("available");
  });

  it("records a controlled failure run", async () => {
    const start = await startRun(req("/api/runs/start", {
      run_id: "http-fail-1",
      project_id: "connect-http-agent",
      project_name: "HTTP",
      workflow_id: "main",
      summary: "P0 outage",
    }, "shared-ingest"));
    expect(start.status).toBe(201);
    const failed = await failRun(req("/api/runs/fail", {
      run_id: "http-fail-1",
      error_summary: "account lookup failed",
    }, "shared-ingest"));
    expect(failed.status).toBeLessThan(300);
  });
});
