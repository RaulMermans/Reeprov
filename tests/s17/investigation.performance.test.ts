import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createInvestigationRoute, GET as listInvestigations } from "@/app/api/investigations/route";
import { GET as getInvestigationRoute } from "@/app/api/investigations/[investigationId]/route";
import { ProjectStore } from "@/lib/projects/projectStore";
import { fileRunStore } from "@/lib/runs/runStore";
import { runRecordSchema } from "@/lib/proof-layer/schemas";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s17-perf-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_ACCESS_KEY"] = originalAccess;
  await rm(tmpDir, { recursive: true, force: true });
});

describe("investigation performance (synthetic)", () => {
  it("creates, lists, and reads a case within local budgets", async () => {
    await ProjectStore.createProject({ id: "perf-proj", name: "Perf" });
    await fileRunStore.createRun(runRecordSchema.parse({
      run_id: "run_perf",
      workflow_id: "main",
      project_id: "perf-proj",
      project_name: "Perf",
      status: "failed",
      started_at: "2026-01-01T00:00:00.000Z",
      model_calls_count: 0,
      tool_calls_count: 0,
      evals_passed: 0,
      evals_failed: 1,
      artifact_refs: [],
      summary: "perf",
    }));
    const headers = { "x-reeprov-key": "access-key", "content-type": "application/json" };
    const t0 = performance.now();
    const created = await createInvestigationRoute(new Request("http://localhost/api/investigations", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: "perf-proj", baselineRunId: "run_perf" }),
    }));
    const createMs = performance.now() - t0;
    const id = ((await created.json()) as { investigation: { id: string } }).investigation.id;
    const t1 = performance.now();
    await listInvestigations(new Request("http://localhost/api/investigations", { headers }));
    const listMs = performance.now() - t1;
    const t2 = performance.now();
    await getInvestigationRoute(new Request(`http://localhost/api/investigations/${id}`, { headers }), {
      params: Promise.resolve({ investigationId: id }),
    });
    const readMs = performance.now() - t2;
    expect(createMs).toBeLessThan(1500);
    expect(listMs).toBeLessThan(1000);
    expect(readMs).toBeLessThan(1000);
  });
});
