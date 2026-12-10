import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as importArtifact } from "@/app/api/ingest/import/route";
import { fileRunStore } from "@/lib/runs/runStore";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s16-import-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "shared-ingest";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_INGEST_KEY"] = originalIngest;
  await rm(tmpDir, { recursive: true, force: true });
});

function req(body: unknown, key = "shared-ingest") {
  return new Request("http://localhost/api/ingest/import", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-reeprov-key": key,
      "x-reeprov-project-id": "import-proj",
    },
    body: JSON.stringify(body),
  });
}

describe("offline artifact import", () => {
  it("imports OTLP JSON as imported evidence", async () => {
    const res = await importArtifact(req({
      resourceSpans: [{
        resource: { attributes: [{ key: "service.name", value: { stringValue: "offline" } }] },
        scopeSpans: [{
          spans: [{
            traceId: "dddddddddddddddddddddddddddddddd",
            spanId: "eeeeeeeeeeeeeeee",
            name: "offline-span",
            kind: 1,
            startTimeUnixNano: "1700000000000000000",
            endTimeUnixNano: "1700000001000000000",
            attributes: [],
          }],
        }],
      }],
    }));
    expect(res.status).toBe(201);
    const body = await res.json() as { run_id: string; imported: boolean };
    expect(body.imported).toBe(true);
    const stored = await fileRunStore.getRun(body.run_id);
    expect(stored?.runRecord.project_id).toBe("import-proj");
  });

  it("rejects unknown schemas, executables, and overwrite", async () => {
    expect((await importArtifact(req({ random: true }))).status).toBeGreaterThanOrEqual(400);
    const zip = new Request("http://localhost/api/ingest/import", {
      method: "POST",
      headers: { "content-type": "application/zip", "x-reeprov-key": "shared-ingest", "x-reeprov-project-id": "import-proj" },
      body: "PK",
    });
    expect((await importArtifact(zip)).status).toBeGreaterThanOrEqual(400);

    const payload = { adapter: "langgraph", run_id: "import_once", nodes: [{ id: "n1", name: "n1", started_at: "2026-01-01T00:00:00.000Z" }] };
    expect((await importArtifact(req(payload))).status).toBe(201);
    expect((await importArtifact(req(payload))).status).toBe(409);
  });
});
