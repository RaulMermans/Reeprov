import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createInvestigationRoute } from "@/app/api/investigations/route";
import { PATCH as patchInvestigation } from "@/app/api/investigations/[investigationId]/route";
import { ProjectStore } from "@/lib/projects/projectStore";
import { fileRunStore } from "@/lib/runs/runStore";
import { runRecordSchema } from "@/lib/proof-layer/schemas";
import { saveCanonicalRun } from "@/lib/core/capture/persistence";
import { validateMutation } from "@/lib/core/fork/validation";
import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s18-exp-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
  process.env["REEPROV_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function dash(path: string, body: unknown) {
  return new Request(`http://localhost${path}`, {
    method: "PATCH",
    headers: { "x-reeprov-key": "access-key", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function setup() {
  await ProjectStore.createProject({ id: "p18e", name: "E" });
  await fileRunStore.createRun(runRecordSchema.parse({
    run_id: "run_e", workflow_id: "w", project_id: "p18e", project_name: "E", status: "completed",
    started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "e",
  }));
  await saveCanonicalRun(runArtifactSchema.parse({
    schema_version: "1.0.0-alpha",
    identity: { run_id: "run_e", project_id: "p18e", workflow_id: "w", created_at: "2026-01-01T00:00:00.000Z" },
    execution: { status: "completed", started_at: "2026-01-01T00:00:00.000Z", summary: "" },
    provenance: { capture_method: "imported_fixture" },
    trajectory: [{ step_id: "s1", step_index: 0, step_type: "tool_call", name: "t", started_at: "2026-01-01T00:00:00.000Z", status: "completed" }],
    boundaries: [{ boundary_id: "b1", sequence_index: 0, boundary_type: "tool_call", name: "t", timestamp: "2026-01-01T00:00:00.000Z", input: { captured: true } }],
    checkpoints: [{ checkpoint_id: "start", step_id: "s1", run_id: "run_e", capture_kind: "REGISTERED", restorable: false, created_at: "2026-01-01T00:00:00.000Z" }],
  }));
  const created = await createInvestigationRoute(new Request("http://localhost/api/investigations", {
    method: "POST",
    headers: { "x-reeprov-key": "access-key", "content-type": "application/json" },
    body: JSON.stringify({ projectId: "p18e", baselineRunId: "run_e" }),
  }));
  return (await created.json() as { investigation: { id: string; version: number } }).investigation;
}

describe("experiment specification", () => {
  it("rejects unsupported mutations", () => {
    const check = validateMutation({
      mutation_id: "m1",
      mutation_type: "tool_exposure",
      target_identifier: "x",
      description: "nope",
      mutated_value: true,
    });
    expect(check.valid).toBe(false);
    expect(check.code).toBe("UNSUPPORTED_MUTATION");
  });

  it("creates a durable experiment and rejects a missing checkpoint fork", async () => {
    const inv = await setup();
    const missing = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      expectedVersion: inv.version,
      action: "create_experiment",
      mode: "controlled_checkpoint_fork",
      checkpointId: "does-not-exist",
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(missing.status).toBe(400);

    const created = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      expectedVersion: inv.version,
      action: "create_experiment",
      mode: "imported_candidate",
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(created.status).toBe(200);
    const body = await created.json() as { experiment: { id: string; specFingerprint: string; status: string }; investigation: { workflowExperiments: unknown[] } };
    expect(body.experiment.specFingerprint).toMatch(/^sha256:/);
    expect(body.investigation.workflowExperiments).toHaveLength(1);
  });
});
