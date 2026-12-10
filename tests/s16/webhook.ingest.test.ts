import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as startRun } from "@/app/api/runs/start/route";
import { POST as ingestEvents } from "@/app/api/traces/events/route";
import { POST as completeRun } from "@/app/api/runs/complete/route";
import { fileRunStore } from "@/lib/runs/runStore";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s16-hook-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "shared-ingest";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_INGEST_KEY"] = originalIngest;
  await rm(tmpDir, { recursive: true, force: true });
});

function req(path: string, body: unknown) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-reeprov-key": "shared-ingest" },
    body: JSON.stringify(body),
  });
}

describe("webhook-compatible REST ingest", () => {
  it("accepts start, duplicate retry, error event, and complete", async () => {
    const start = await startRun(req("/api/runs/start", {
      run_id: "hook-1",
      project_id: "webhook-agent",
      project_name: "Webhook",
      workflow_id: "main",
      summary: "n8n-style HTTP",
    }));
    expect(start.status).toBe(201);
    const eventBody = {
      events: [{
        event_id: "hook-1::tool",
        run_id: "hook-1",
        workflow_id: "main",
        timestamp: new Date().toISOString(),
        event_type: "tool_call_completed",
        status: "completed",
      }],
    };
    expect((await ingestEvents(req("/api/traces/events", eventBody))).status).toBeLessThan(300);
    const dup = await ingestEvents(req("/api/traces/events", eventBody));
    const dupJson = await dup.json() as { duplicates: number };
    expect(dupJson.duplicates).toBe(1);
    await ingestEvents(req("/api/traces/events", {
      events: [{
        event_id: "hook-1::err",
        run_id: "hook-1",
        workflow_id: "main",
        timestamp: new Date().toISOString(),
        event_type: "error",
        status: "failed",
        output_summary: "controlled failure",
      }],
    }));
    expect((await completeRun(req("/api/runs/complete", { run_id: "hook-1", summary: "done" }))).status).toBeLessThan(300);
    expect((await fileRunStore.getRun("hook-1"))?.runRecord.project_id).toBe("webhook-agent");
  });
});
