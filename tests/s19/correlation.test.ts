import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectStore } from "@/lib/projects/projectStore";
import { fileRunStore } from "@/lib/runs/runStore";
import { runRecordSchema } from "@/lib/proof-layer/schemas";
import { saveCanonicalRun } from "@/lib/core/capture/persistence";
import { runArtifactSchema, type RunArtifact } from "@/lib/core/contracts/runArtifact";
import { createInvestigation } from "@/lib/core/investigation/service";
import {
  associateCandidate,
  cancelExperiment,
  createExperiment,
  verifyExperiment,
} from "@/lib/core/investigation/experimentWorkflow";
import { InvestigationError } from "@/lib/core/investigation/errors";
import type { ExperimentMutation } from "@/lib/core/contracts/lineage";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s19-corr-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
  process.env["REEPROV_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

const MUT: ExperimentMutation = {
  mutation_id: "mut_policy",
  mutation_type: "state_patch",
  target_identifier: "/policy",
  description: "policy",
  mutated_value: true,
};

function artifact(runId: string, projectId: string, extra: Record<string, unknown> = {}): RunArtifact {
  return runArtifactSchema.parse({
    schema_version: "1.0.0-alpha",
    identity: { run_id: runId, project_id: projectId, workflow_id: "w", created_at: "2026-01-01T00:00:00.000Z" },
    execution: { status: "completed", started_at: "2026-01-01T00:00:00.000Z", summary: "" },
    provenance: { capture_method: "imported_fixture", metadata: extra.provenanceMetadata ?? {} },
    trajectory: [{ step_id: "s1", step_index: 0, step_type: "tool_call", name: "t", started_at: "2026-01-01T00:00:00.000Z", status: "completed" }],
    boundaries: [{ boundary_id: "b1", sequence_index: 0, boundary_type: "tool_call", name: "t", timestamp: "2026-01-01T00:00:00.000Z", input: { captured: true } }],
    checkpoints: [{ checkpoint_id: "start", step_id: "s1", run_id: runId, capture_kind: "REGISTERED", restorable: false, created_at: "2026-01-01T00:00:00.000Z" }],
    lineage: extra.lineage ?? { mutations: [] },
  });
}

async function seedProject(projectId = "p19") {
  await ProjectStore.createProject({ id: projectId, name: "P19" });
  await fileRunStore.createRun(runRecordSchema.parse({
    run_id: "run_base", workflow_id: "w", project_id: projectId, project_name: "P19", status: "completed",
    started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "b",
  }));
  await saveCanonicalRun(artifact("run_base", projectId));
  const inv = await createInvestigation({ projectId, baselineRunId: "run_base", title: "t", actor: "t" });
  return inv;
}

async function saveChild(projectId: string, runId: string, lineage: Record<string, unknown>, provenanceMetadata: Record<string, unknown> = {}) {
  await fileRunStore.createRun(runRecordSchema.parse({
    run_id: runId, workflow_id: "w", project_id: projectId, project_name: "P19", status: "completed",
    started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "c",
  }));
  await saveCanonicalRun(artifact(runId, projectId, { lineage, provenanceMetadata }));
}

describe("S19 experiment correlation", () => {
  it("rejects missing and incorrect host correlation nonces", async () => {
    const inv = await seedProject();
    const created = await createExperiment(inv.id, inv.version, {
      mode: "controlled_checkpoint_fork",
      checkpointId: "start",
      mutations: [MUT],
      runtimeAdapterId: "example.incident-triage",
    });
    await saveChild("p19", "run_ok", {
      parent_run_id: "run_base",
      baseline_run_id: "run_base",
      fork_checkpoint_id: "start",
      mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });

    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_ok"))
      .rejects.toMatchObject({ code: "missing_correlation" });
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_ok", { correlationNonce: "wrong" }))
      .rejects.toMatchObject({ code: "correlation_mismatch" });
  });

  it("rejects incorrect baseline, checkpoint, mutation, adapter, and cross-project candidates", async () => {
    const inv = await seedProject();
    const created = await createExperiment(inv.id, inv.version, {
      mode: "controlled_checkpoint_fork",
      checkpointId: "start",
      mutations: [MUT],
      runtimeAdapterId: "example.incident-triage",
    });
    const nonce = created.experiment.hostCorrelation!.nonce;

    await saveChild("p19", "run_wrong_parent", {
      parent_run_id: "other", baseline_run_id: "other", fork_checkpoint_id: "start", mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_wrong_parent", { correlationNonce: nonce }))
      .rejects.toMatchObject({ code: "incorrect_baseline" });

    await saveChild("p19", "run_wrong_ckpt", {
      parent_run_id: "run_base", baseline_run_id: "run_base", fork_checkpoint_id: "elsewhere", mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_wrong_ckpt", { correlationNonce: nonce }))
      .rejects.toMatchObject({ code: "incorrect_checkpoint" });

    await saveChild("p19", "run_wrong_mut", {
      parent_run_id: "run_base", baseline_run_id: "run_base", fork_checkpoint_id: "start",
      mutations: [{ ...MUT, mutated_value: false }],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_wrong_mut", { correlationNonce: nonce }))
      .rejects.toMatchObject({ code: "incorrect_mutation" });

    await saveChild("p19", "run_wrong_adapter", {
      parent_run_id: "run_base", baseline_run_id: "run_base", fork_checkpoint_id: "start", mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "other.adapter" } } });
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_wrong_adapter", { correlationNonce: nonce }))
      .rejects.toMatchObject({ code: "incorrect_adapter" });

    await ProjectStore.createProject({ id: "other-proj", name: "O" });
    await fileRunStore.createRun(runRecordSchema.parse({
      run_id: "run_other_proj", workflow_id: "w", project_id: "other-proj", project_name: "O", status: "completed",
      started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "x",
    }));
    await saveCanonicalRun(artifact("run_other_proj", "other-proj", {
      lineage: { parent_run_id: "run_base", baseline_run_id: "run_base", fork_checkpoint_id: "start", mutations: [MUT] },
      provenanceMetadata: { fork: { adapter: { adapter_id: "example.incident-triage" } } },
    }));
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_other_proj", { correlationNonce: nonce }))
      .rejects.toMatchObject({ code: "cross_project" });
  });

  it("rejects reused nonce on another experiment and conflicting duplicate candidates", async () => {
    const inv = await seedProject();
    const a = await createExperiment(inv.id, inv.version, {
      mode: "controlled_checkpoint_fork", checkpointId: "start", mutations: [MUT], runtimeAdapterId: "example.incident-triage",
    });
    const b = await createExperiment(a.investigation.id, a.investigation.version, {
      mode: "controlled_checkpoint_fork", checkpointId: "start", mutations: [MUT], runtimeAdapterId: "example.incident-triage",
    });
    await saveChild("p19", "run_ok", {
      parent_run_id: "run_base", baseline_run_id: "run_base", fork_checkpoint_id: "start", mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });
    await expect(associateCandidate(b.investigation.id, b.investigation.version, b.experiment.id, "run_ok", {
      correlationNonce: a.experiment.hostCorrelation!.nonce,
    })).rejects.toMatchObject({ code: "correlation_mismatch" });

    const linked = await associateCandidate(b.investigation.id, b.investigation.version, b.experiment.id, "run_ok", {
      correlationNonce: b.experiment.hostCorrelation!.nonce,
    });
    await saveChild("p19", "run_ok2", {
      parent_run_id: "run_base", baseline_run_id: "run_base", fork_checkpoint_id: "start", mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });
    await expect(associateCandidate(linked.id, linked.version, b.experiment.id, "run_ok2", {
      correlationNonce: b.experiment.hostCorrelation!.nonce,
    })).rejects.toMatchObject({ code: "conflicting_candidate" });
  });

  it("rejects candidate bound to another experiment id", async () => {
    const inv = await seedProject();
    const created = await createExperiment(inv.id, inv.version, {
      mode: "controlled_checkpoint_fork", checkpointId: "start", mutations: [MUT], runtimeAdapterId: "example.incident-triage",
    });
    await saveChild("p19", "run_bound", {
      parent_run_id: "run_base",
      baseline_run_id: "run_base",
      fork_checkpoint_id: "start",
      experiment_id: "ex_other",
      mutations: [MUT],
    }, { fork: { adapter: { adapter_id: "example.incident-triage" } } });
    await expect(associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_bound", {
      correlationNonce: created.experiment.hostCorrelation!.nonce,
    })).rejects.toMatchObject({ code: "unrelated_experiment" });
  });

  it("marks independently captured candidates as descriptive and blocks verify without evidence", async () => {
    const inv = await seedProject();
    const created = await createExperiment(inv.id, inv.version, { mode: "independently_captured_candidate" });
    await saveChild("p19", "run_indep", { mutations: [] });
    const linked = await associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "run_indep");
    expect(linked.workflowExperiments[0]?.candidateProvenance).toBe("descriptive");
    await expect(verifyExperiment(linked.id, linked.version, created.experiment.id))
      .rejects.toMatchObject({ code: "insufficient_evidence" });

    const cancelled = await cancelExperiment(linked.id, linked.version, created.experiment.id);
    await expect(verifyExperiment(cancelled.id, cancelled.version, created.experiment.id))
      .rejects.toBeInstanceOf(InvestigationError);
  });
});
