import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as importArtifact } from "@/app/api/ingest/import/route";
import { POST as webhookStart } from "@/app/api/runs/start/route";
import { fileRunStore } from "@/lib/runs/runStore";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s19-import-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "shared-ingest";
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("artifact import and webhook path", () => {
  it("keeps imported evidence in the requested project and rejects a second project overwrite of the same run id", async () => {
    const payload = {
      adapter: "langgraph",
      run_id: "import_iso_1",
      nodes: [{ id: "n1", name: "n1", started_at: "2026-01-01T00:00:00.000Z" }],
    };
    const a = await importArtifact(new Request("http://localhost/api/ingest/import", {
      method: "POST",
      headers: { "content-type": "application/json", "x-reeprov-key": "shared-ingest", "x-reeprov-project-id": "proj-a" },
      body: JSON.stringify(payload),
    }));
    expect(a.status).toBe(201);
    const stored = await fileRunStore.getRun("import_iso_1");
    expect(stored?.runRecord.project_id).toBe("proj-a");

    const b = await importArtifact(new Request("http://localhost/api/ingest/import", {
      method: "POST",
      headers: { "content-type": "application/json", "x-reeprov-key": "shared-ingest", "x-reeprov-project-id": "proj-b" },
      body: JSON.stringify(payload),
    }));
    expect(b.status).toBeGreaterThanOrEqual(400);
  });

  it("accepts the documented webhook-compatible run start", async () => {
    const res = await webhookStart(new Request("http://localhost/api/runs/start", {
      method: "POST",
      headers: { "content-type": "application/json", "x-reeprov-key": "shared-ingest" },
      body: JSON.stringify({
        run_id: "hook-s19",
        project_id: "hook-proj",
        project_name: "Hook",
        workflow_id: "main",
        summary: "webhook",
      }),
    }));
    expect(res.status).toBeLessThan(300);
    const body = await res.json() as { run_id?: string };
    expect(body.run_id).toBeTruthy();
  });
});
