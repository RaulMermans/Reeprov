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
import { saveRunComparison } from "@/lib/core/comparison/persistence";
import { saveEvaluationRun } from "@/lib/core/evals/persistence";
import { canTransitionExperiment } from "@/lib/core/contracts/investigationExperiment";
import { runArtifactSchema, type RunArtifact } from "@/lib/core/contracts/runArtifact";
import type { RunComparison } from "@/lib/core/contracts/comparison";
import type { EvaluationRun } from "@/lib/core/contracts/evalDefinitions";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s18-int-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
  process.env["REEPROV_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_ACCESS_KEY"] = originalAccess;
  await rm(tmpDir, { recursive: true, force: true });
});

function dash(path: string, init: RequestInit = {}) {
  return new Request(`http://localhost${path}`, {
    ...init,
    headers: { "x-reeprov-key": "access-key", "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

function canonical(runId: string, projectId: string, output = 1): RunArtifact {
  return runArtifactSchema.parse({
    schema_version: "1.0.0-alpha",
    identity: { run_id: runId, project_id: projectId, workflow_id: "w", created_at: "2026-01-01T00:00:00.000Z" },
    execution: { status: "completed", started_at: "2026-01-01T00:00:00.000Z", summary: "" },
    provenance: { capture_method: "imported_fixture" },
    trajectory: [{ step_id: "s1", step_index: 0, step_type: "tool_call", name: "lookup", started_at: "2026-01-01T00:00:00.000Z", status: "completed", output: { v: output } }],
    boundaries: [{
      boundary_id: `bnd:${runId}:0`,
      sequence_index: 0,
      boundary_type: "tool_call",
      name: "lookup",
      started_at: "2026-01-01T00:00:00.000Z",
      timestamp: "2026-01-01T00:00:00.000Z",
      input: { captured: true, content: { q: "a" } },
      output: { captured: true, content: { v: output } },
    }],
  });
}

async function seed(projectId = "p18", runId = "run_base") {
  await ProjectStore.createProject({ id: projectId, name: "P18" });
  await fileRunStore.createRun(runRecordSchema.parse({
    run_id: runId, workflow_id: "w", project_id: projectId, project_name: "P18", status: "completed",
    started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "base",
  }));
  await saveCanonicalRun(canonical(runId, projectId));
  return { projectId, runId };
}

describe("Sprint 18 integrity", () => {
  it("rejects caller-controlled verified improvement", async () => {
    const { projectId, runId } = await seed();
    const created = await createInvestigationRoute(dash("/api/investigations", {
      method: "POST",
      body: JSON.stringify({ projectId, baselineRunId: runId }),
    }));
    const inv = (await created.json() as { investigation: { id: string; version: number } }).investigation;
    const verified = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: inv.version,
        action: "resolve",
        resolutionKind: "verified_improvement",
        verificationStatus: "verified",
        summary: "I declare this fixed",
      }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(verified.status).toBe(400);
    const body = await verified.json() as { code: string };
    expect(body.code).toBe("unverified_claim");
  });

  it("rejects cross-project comparison and evaluation attachments", async () => {
    const { projectId, runId } = await seed();
    await ProjectStore.createProject({ id: "other", name: "Other" });
    await fileRunStore.createRun(runRecordSchema.parse({
      run_id: "run_other", workflow_id: "w", project_id: "other", project_name: "Other", status: "completed",
      started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "o",
    }));
    await saveCanonicalRun(canonical("run_other", "other"));
    const created = await createInvestigationRoute(dash("/api/investigations", {
      method: "POST", body: JSON.stringify({ projectId, baselineRunId: runId }),
    }));
    const inv = (await created.json() as { investigation: { id: string; version: number } }).investigation;
    await saveRunComparison({
      comparison_id: "cmp_other",
      schema_version: "1.0.0",
      baseline_run_id: "run_other",
      candidate_run_id: "run_other",
      project_id: "other",
      relationship: "INDEPENDENT",
      created_at: "2026-01-01T00:00:00.000Z",
      configuration_diff: { identical: true, changed_agent: false, changed_model: false, changed_parameters: false, changed_prompts: false, changed_skills: false, changed_tools: false, changed_permissions: false, changed_workflow: false, changed_runtime_config: false, differences: {}, summary: [] },
      execution_alignment: {
        aligned_steps: [],
        aligned_boundaries: [],
        alignment_summary: { total_baseline_steps: 0, total_candidate_steps: 0, matched_count: 0, modified_count: 0, baseline_only_count: 0, candidate_only_count: 0, ambiguous_count: 0 },
      },
      evidence_diff: {},
      metrics_diff: {},
      outcome_diff: { baseline_status: "completed", candidate_status: "completed", status_changed: false },
      verdict: "NEUTRAL",
    } as unknown as RunComparison);
    const cmp = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: inv.version, action: "attach_experiment", kind: "linked_alternative", comparisonId: "cmp_other" }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(cmp.status).toBe(403);

    await saveEvaluationRun({
      evaluation_run_id: "ev_other",
      suite_id: "s",
      suite_version: 1,
      target_run_ids: ["run_other"],
      status: "COMPLETED",
      started_at: "2026-01-01T00:00:00.000Z",
      results: [],
      summary: { total: 0, passed: 0, failed: 0, errors: 0, missing_evidence: 0, pass_rate: 0, suite_verdict: "FAILED", verdict_reason: "x", critical_failures: [] },
    } as unknown as EvaluationRun);
    const ev = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: inv.version, action: "attach_evaluation", evaluationRunId: "ev_other" }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(ev.status).toBe(403);
  });

  it("rejects a missing specific boundary on a canonical run", async () => {
    const { projectId, runId } = await seed();
    const created = await createInvestigationRoute(dash("/api/investigations", {
      method: "POST", body: JSON.stringify({ projectId, baselineRunId: runId }),
    }));
    const inv = (await created.json() as { investigation: { id: string; version: number } }).investigation;
    const pin = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: inv.version,
        action: "attach_evidence",
        kind: "boundary",
        sourceId: "no-such-boundary",
        runId,
        boundaryId: "no-such-boundary",
      }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(pin.status).toBe(400);
  });

  it("uses deterministic experiment transitions", () => {
    expect(canTransitionExperiment("draft", "validating")).toBe(true);
    expect(canTransitionExperiment("verification_complete", "draft")).toBe(false);
    expect(canTransitionExperiment("awaiting_host", "evidence_received")).toBe(true);
  });
});
