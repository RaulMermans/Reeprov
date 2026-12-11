import { randomUUID } from "node:crypto";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { hashPayload } from "@/lib/core/capture/hashing";
import { compareRuns, saveRunComparison } from "@/lib/core/comparison";
import { evaluateRun } from "@/lib/core/evals/runner";
import { getEvalSuite } from "@/lib/core/evals/persistence";
import { assessCheckpoint } from "@/lib/core/fork/restorability";
import { validateMutation } from "@/lib/core/fork/validation";
import { buildReplayPlan } from "@/lib/core/replay/planner";
import { ReplayRuntime } from "@/lib/core/replay/runtime";
import { RegressionCaseCuration } from "@/lib/core/regression/curation";
import type { ExperimentMutation } from "@/lib/core/contracts/lineage";
import type { Investigation } from "../contracts/investigation";
import {
  canTransitionExperiment,
  experimentSpecificationSchema,
  EXPERIMENT_MANIFEST_VERSION,
  type ExperimentMode,
  type ExperimentSpecification,
  type ExperimentStatus,
  type HostCorrelation,
  type InvestigationExperiment,
} from "../contracts/investigationExperiment";
import { InvestigationError } from "./errors";
import { fingerprintCanonical } from "./fingerprint";
import { assertProjectRun } from "./references";
import { changeStatus, readInvestigation } from "./service";
import { saveInvestigation } from "./persistence";
import { deriveVerificationRecord } from "./verification";

const HOST_MODES = new Set<ExperimentMode>(["strict_host_replay", "partial_host_replay", "controlled_checkpoint_fork"]);
const CONTROLLED_MODES = HOST_MODES;

function mutationIdentity(mutations: ExperimentMutation[]) {
  return hashPayload(mutations.map((m) => ({
    mutation_id: m.mutation_id,
    mutation_type: m.mutation_type,
    target_identifier: m.target_identifier,
    mutated_value: m.mutated_value,
  })));
}

function candidateAdapterId(candidate: Awaited<ReturnType<typeof getCanonicalRun>>): string | undefined {
  const fork = candidate?.provenance?.metadata?.["fork"] as { adapter?: { adapter_id?: string } } | undefined;
  return fork?.adapter?.adapter_id ?? candidate?.lineage?.checkpoint_reference?.resume_adapter?.adapter_id;
}

function nowIso() {
  return new Date().toISOString();
}

function specFingerprint(spec: ExperimentSpecification): string {
  return hashPayload({
    investigationId: spec.investigationId,
    baselineRunId: spec.baselineRunId,
    mode: spec.mode,
    checkpointId: spec.checkpointId ?? "",
    mutations: spec.mutations,
    suite: spec.evaluationSuiteId ?? "",
    suiteVersion: spec.evaluationSuiteVersion ?? 0,
    sideEffectPolicy: spec.sideEffectPolicy,
    adapter: spec.runtimeAdapterId ?? "",
  });
}

export function hostCommandFor(spec: ExperimentSpecification, adapterModule = "<ADAPTER_MODULE>"): string {
  if (spec.mode === "strict_host_replay") {
    return `reeprov host-replay --run ${spec.baselineRunId} --adapter ${adapterModule} --upload`;
  }
  if (spec.mode === "partial_host_replay") {
    return `reeprov host-replay --run ${spec.baselineRunId} --adapter ${adapterModule} --allow-partial --upload`;
  }
  if (spec.mode === "controlled_checkpoint_fork") {
    return `reeprov host-fork --run ${spec.baselineRunId} --adapter ${adapterModule} --checkpoint ${spec.checkpointId ?? "<CHECKPOINT>"} --mutations mutations.json --upload`;
  }
  return "";
}

export function experimentManifest(exp: InvestigationExperiment) {
  return {
    manifest_version: EXPERIMENT_MANIFEST_VERSION,
    experiment_id: exp.id,
    investigation_id: exp.investigationId,
    project_id: exp.projectId,
    baseline_run_id: exp.baselineRunId,
    mode: exp.mode,
    checkpoint_id: exp.specification.checkpointId,
    adapter_id: exp.specification.runtimeAdapterId,
    side_effect_policy: exp.specification.sideEffectPolicy,
    spec_fingerprint: exp.specFingerprint,
    correlation: exp.hostCorrelation,
    host_command: exp.hostCommand,
    mutations: exp.specification.mutations,
    note: "Does not include credentials. Execute on a compatible host; do not treat this as server-side execution.",
  };
}

function bumpExperiment(exp: InvestigationExperiment, status: ExperimentStatus, failure?: string): InvestigationExperiment {
  if (!canTransitionExperiment(exp.status, status)) {
    throw new InvestigationError("illegal_transition", `Cannot change experiment status from ${exp.status} to ${status}.`);
  }
  return { ...exp, status, failure, updatedAt: nowIso(), version: exp.version + 1 };
}

async function replaceExperiment(inv: Investigation, nextExp: InvestigationExperiment, expectedVersion: number): Promise<Investigation> {
  const workflowExperiments = inv.workflowExperiments.map((e) => e.id === nextExp.id ? nextExp : e);
  const experiments = inv.experiments.map((e) => e.id === nextExp.id
    ? { ...e, candidateRunId: nextExp.candidateRunId, comparisonId: nextExp.comparisonRef, replayId: nextExp.replayId }
    : e);
  return saveInvestigation({
    ...inv,
    workflowExperiments,
    experiments,
    comparisonRefs: nextExp.comparisonRef && !inv.comparisonRefs.includes(nextExp.comparisonRef)
      ? [...inv.comparisonRefs, nextExp.comparisonRef]
      : inv.comparisonRefs,
    evaluationRefs: [...inv.evaluationRefs, ...nextExp.evaluationRefs.filter((id) => !inv.evaluationRefs.includes(id))],
    version: inv.version + 1,
    updatedAt: nowIso(),
    activity: [...inv.activity, {
      id: randomUUID(),
      investigationId: inv.id,
      type: "experiment_updated",
      at: nowIso(),
      refs: { experimentId: nextExp.id, status: nextExp.status },
    }],
  }, expectedVersion);
}

export async function assessReplayEligibility(baselineRunId: string) {
  const source = await getCanonicalRun(baselineRunId);
  if (!source) throw new InvestigationError("unknown_run", "Baseline execution not found.", 404);
  const plan = await buildReplayPlan(source, { mode: "VALIDATION_ONLY" });
  return {
    verdict: plan.replayability_verdict,
    mode: plan.mode,
    unsupported: plan.unsupported_features ?? [],
    missing: plan.missing_evidence ?? [],
    plan,
    note: plan.replayability_verdict === "REPLAYABLE"
      ? "Recorded/offline replay is an evidence playback classification, not a claim of live agent re-execution unless a host adapter is used."
      : "Replay is not fully supported for this evidence.",
  };
}

export async function assessCheckpoints(baselineRunId: string) {
  const source = await getCanonicalRun(baselineRunId);
  if (!source) throw new InvestigationError("unknown_run", "Baseline execution not found.", 404);
  return (source.checkpoints ?? []).map((checkpoint) => {
    const assessment = assessCheckpoint(source, checkpoint);
    return {
      checkpoint_id: checkpoint.checkpoint_id,
      capture_kind: checkpoint.capture_kind,
      advertised_restorable: assessment.advertised_restorable,
      status: assessment.status,
      boundary_cursor: checkpoint.boundary_cursor,
      resume_adapter: checkpoint.resume_adapter,
    };
  });
}

export async function createExperiment(
  investigationId: string,
  expectedVersion: number,
  input: {
    mode: ExperimentMode;
    hypothesisId?: string;
    checkpointId?: string;
    mutations?: ExperimentMutation[];
    runtimeAdapterId?: string;
    runtimeAdapterVersion?: string;
    evaluationSuiteId?: string;
    evaluationSuiteVersion?: number;
    actor?: string;
  },
): Promise<{ investigation: Investigation; experiment: InvestigationExperiment; manifest: ReturnType<typeof experimentManifest> }> {
  const inv = await readInvestigation(investigationId);
  if (inv.version !== expectedVersion) {
    const { InvestigationConcurrencyError } = await import("./persistence");
    throw new InvestigationConcurrencyError(inv.version);
  }
  const spec = experimentSpecificationSchema.parse({
    investigationId,
    baselineRunId: inv.baselineRunId,
    hypothesisId: input.hypothesisId,
    mode: input.mode,
    runtimeAdapterId: input.runtimeAdapterId,
    runtimeAdapterVersion: input.runtimeAdapterVersion,
    checkpointId: input.checkpointId,
    mutations: input.mutations ?? [],
    evaluationSuiteId: input.evaluationSuiteId,
    evaluationSuiteVersion: input.evaluationSuiteVersion,
    sideEffectPolicy: "non_destructive",
    expectedEvidence: HOST_MODES.has(input.mode) ? ["host_canonical_run"] : ["replay_result"],
  });
  for (const mutation of spec.mutations) {
    const check = validateMutation(mutation);
    if (!check.valid) throw new InvestigationError(check.code ?? "UNSUPPORTED_MUTATION", check.error ?? "Unsupported mutation.");
  }
  if (spec.mode === "controlled_checkpoint_fork") {
    if (!spec.checkpointId) throw new InvestigationError("missing_checkpoint", "Controlled fork requires a checkpoint.");
    const checkpoints = await assessCheckpoints(inv.baselineRunId);
    const selected = checkpoints.find((c) => c.checkpoint_id === spec.checkpointId);
    if (!selected) throw new InvestigationError("missing_checkpoint", "Checkpoint is not present on the baseline.");
  }
  let status: ExperimentStatus = "draft";
  let failure: string | undefined;
  try {
    const eligibility = await assessReplayEligibility(inv.baselineRunId);
    if (spec.mode === "recorded_offline_replay" && eligibility.verdict === "NOT_REPLAYABLE") {
      status = "unsupported";
      failure = "Baseline is not replayable from recorded evidence.";
    } else if (spec.mode === "strict_host_replay" && !spec.runtimeAdapterId) {
      status = "blocked";
      failure = "Host replay requires a runtime adapter identity. Studio will not execute host code.";
    } else {
      status = HOST_MODES.has(spec.mode) ? "awaiting_host" : "ready";
    }
  } catch (err) {
    status = "blocked";
    failure = (err as Error).message;
  }
  const id = `ex_${randomUUID().slice(0, 10)}`;
  const fingerprint = specFingerprint(spec);
  const correlation: HostCorrelation | undefined = HOST_MODES.has(spec.mode) ? {
    experimentId: id,
    projectId: inv.projectId,
    baselineRunId: inv.baselineRunId,
    mode: spec.mode,
    executionMode: spec.mode,
    adapterId: spec.runtimeAdapterId,
    checkpointId: spec.checkpointId,
    manifestVersion: EXPERIMENT_MANIFEST_VERSION,
    specFingerprint: fingerprint,
    nonce: randomUUID(),
  } : undefined;
  const createdAt = nowIso();
  const experiment: InvestigationExperiment = {
    id,
    schemaVersion: 1,
    investigationId: inv.id,
    projectId: inv.projectId,
    baselineRunId: inv.baselineRunId,
    mode: spec.mode,
    status,
    hypothesisRefs: input.hypothesisId ? [input.hypothesisId] : [],
    specification: spec,
    specFingerprint: fingerprint,
    executionRefs: [inv.baselineRunId],
    hostCorrelation: correlation,
    hostCommand: hostCommandFor(spec, spec.runtimeAdapterId ?? "<ADAPTER_MODULE>"),
    evaluationRefs: [],
    regressionRefs: [],
    failure,
    createdAt,
    updatedAt: createdAt,
    version: 1,
  };
  const linkedKind = spec.mode === "controlled_checkpoint_fork" ? "controlled_candidate"
    : spec.mode.includes("replay") ? (spec.mode === "recorded_offline_replay" ? "offline_replay" : "host_replay")
    : "linked_alternative";
  const next: Investigation = {
    ...inv,
    version: inv.version + 1,
    updatedAt: createdAt,
    workflowExperiments: [...inv.workflowExperiments, experiment],
    experiments: [...inv.experiments, {
      id,
      kind: linkedKind,
      baselineRunId: inv.baselineRunId,
      checkpointId: spec.checkpointId,
      mutation: spec.mutations.map((m) => m.mutation_id).join(",") || undefined,
      createdAt,
    }],
    activity: [...inv.activity, {
      id: randomUUID(),
      investigationId: inv.id,
      type: "experiment_created",
      at: createdAt,
      actor: input.actor,
      refs: { experimentId: id, mode: spec.mode, status },
    }],
  };
  const saved = await saveInvestigation(next, expectedVersion);
  if (saved.status === "open" || saved.status === "investigating") {
    const moved = await changeStatus(saved.id, saved.version, "experimenting", input.actor);
    return { investigation: moved, experiment, manifest: experimentManifest(experiment) };
  }
  return { investigation: saved, experiment, manifest: experimentManifest(experiment) };
}

export async function associateCandidate(
  investigationId: string,
  expectedVersion: number,
  experimentId: string,
  candidateRunId: string,
  extras?: { replayId?: string; correlationNonce?: string },
): Promise<Investigation> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp) throw new InvestigationError("not_found", "Experiment not found.", 404);
  await assertProjectRun(inv.projectId, candidateRunId);
  const candidate = await getCanonicalRun(candidateRunId);
  if (!candidate) throw new InvestigationError("unknown_run", "Candidate execution not found.", 404);
  if (exp.candidateRunId && exp.candidateRunId !== candidateRunId) {
    throw new InvestigationError("conflicting_candidate", "A different candidate is already associated with this experiment.");
  }
  if (exp.candidateRunId === candidateRunId) return inv;

  const controlled = CONTROLLED_MODES.has(exp.mode);
  if (controlled) {
    if (!exp.hostCorrelation) {
      throw new InvestigationError("missing_correlation", "Controlled host experiments require association evidence (correlation nonce).");
    }
    if (!extras?.correlationNonce) {
      throw new InvestigationError("missing_correlation", "Host correlation nonce is required for this experiment.");
    }
    if (extras.correlationNonce !== exp.hostCorrelation.nonce) {
      throw new InvestigationError("correlation_mismatch", "Host correlation nonce does not match this experiment.");
    }
    if (exp.hostCorrelation.consumedByRunId && exp.hostCorrelation.consumedByRunId !== candidateRunId) {
      throw new InvestigationError("nonce_reused", "This correlation nonce has already been consumed by another candidate.");
    }
    if (candidate.identity.project_id !== inv.projectId || exp.hostCorrelation.projectId !== inv.projectId) {
      throw new InvestigationError("cross_project", "Candidate belongs to another project.", 403);
    }
    if (candidate.lineage?.experiment_id && candidate.lineage.experiment_id !== exp.id) {
      throw new InvestigationError("unrelated_experiment", "Candidate is bound to a different experiment.");
    }
    const lineageBaseline = candidate.lineage?.baseline_run_id ?? candidate.lineage?.parent_run_id;
    if (lineageBaseline && lineageBaseline !== inv.baselineRunId) {
      throw new InvestigationError("incorrect_baseline", "Candidate does not descend from the investigation baseline.");
    }
    if (exp.mode === "controlled_checkpoint_fork") {
      if (candidate.lineage?.parent_run_id !== inv.baselineRunId) {
        throw new InvestigationError("incompatible_evidence", "Candidate is not a child of the investigation baseline.");
      }
      const expectedCheckpoint = exp.specification.checkpointId;
      const actualCheckpoint = candidate.lineage?.fork_checkpoint_id;
      if (expectedCheckpoint && actualCheckpoint !== expectedCheckpoint) {
        throw new InvestigationError("incorrect_checkpoint", "Candidate checkpoint does not match the experiment specification.");
      }
      const specified = mutationIdentity(exp.specification.mutations);
      const observed = mutationIdentity(candidate.lineage?.mutations ?? []);
      if (exp.specification.mutations.length > 0 && specified !== observed) {
        throw new InvestigationError("incorrect_mutation", "Candidate mutations do not match the experiment specification.");
      }
    }
    const expectedAdapter = exp.specification.runtimeAdapterId ?? exp.hostCorrelation.adapterId;
    const actualAdapter = candidateAdapterId(candidate);
    if (expectedAdapter && actualAdapter && actualAdapter !== expectedAdapter) {
      throw new InvestigationError("incorrect_adapter", "Candidate runtime adapter does not match the experiment specification.");
    }
  }

  const nextExp: InvestigationExperiment = {
    ...bumpExperiment(exp, "evidence_received"),
    candidateRunId,
    forkRunId: exp.mode === "controlled_checkpoint_fork" ? candidateRunId : exp.forkRunId,
    replayId: extras?.replayId ?? exp.replayId,
    candidateProvenance: controlled ? "controlled" : "descriptive",
    hostCorrelation: exp.hostCorrelation
      ? { ...exp.hostCorrelation, consumedByRunId: candidateRunId, candidateRunId }
      : exp.hostCorrelation,
    executionRefs: [...new Set([...exp.executionRefs, candidateRunId])],
  };
  return replaceExperiment(inv, nextExp, expectedVersion);
}

export async function runOfflineReplay(
  investigationId: string,
  expectedVersion: number,
  experimentId: string,
): Promise<Investigation> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp) throw new InvestigationError("not_found", "Experiment not found.", 404);
  if (exp.mode !== "recorded_offline_replay") {
    throw new InvestigationError("unsupported", "In-server playback is only for recorded offline replay. Host replay must run on the developer machine.");
  }
  const source = await getCanonicalRun(inv.baselineRunId);
  if (!source) throw new InvestigationError("unknown_run", "Baseline execution not found.", 404);
  const result = await new ReplayRuntime(source, { persist: true }).replay(source);
  const nextExp: InvestigationExperiment = {
    ...bumpExperiment(exp, "evidence_received"),
    replayId: result.replay_id,
    executionRefs: [...exp.executionRefs, result.replay_id],
  };
  return replaceExperiment(inv, nextExp, expectedVersion);
}

export async function compareExperiment(
  investigationId: string,
  expectedVersion: number,
  experimentId: string,
): Promise<Investigation> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp?.candidateRunId) throw new InvestigationError("insufficient_evidence", "Candidate execution is required before comparison.");
  const baseline = await getCanonicalRun(inv.baselineRunId);
  const candidate = await getCanonicalRun(exp.candidateRunId);
  if (!baseline || !candidate) throw new InvestigationError("insufficient_evidence", "Canonical artifacts missing for comparison.");
  const relationship = candidate.lineage?.parent_run_id === baseline.identity.run_id ? undefined : undefined;
  const comparison = await compareRuns(baseline, candidate, { projectId: inv.projectId });
  await saveRunComparison(comparison);
  const nextExp: InvestigationExperiment = {
    ...bumpExperiment(exp, "comparing"),
    comparisonRef: comparison.comparison_id,
  };
  const saved = await replaceExperiment(inv, { ...nextExp, status: "evaluating" }, expectedVersion);
  void relationship;
  return saved;
}

export async function evaluateExperiment(
  investigationId: string,
  expectedVersion: number,
  experimentId: string,
  suiteId?: string,
  suiteVersion?: number,
): Promise<Investigation> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp?.candidateRunId) throw new InvestigationError("insufficient_evidence", "Candidate execution is required before evaluation.");
  const id = suiteId ?? exp.specification.evaluationSuiteId;
  const version = suiteVersion ?? exp.specification.evaluationSuiteVersion ?? 1;
  if (!id) throw new InvestigationError("missing_suite", "Select a compatible evaluation suite.");
  const suite = await getEvalSuite(id, version);
  if (!suite) throw new InvestigationError("unknown_eval", "Evaluation suite not found.", 404);
  const baseline = await getCanonicalRun(inv.baselineRunId);
  const candidate = await getCanonicalRun(exp.candidateRunId);
  if (!baseline || !candidate) throw new InvestigationError("insufficient_evidence", "Canonical artifacts missing for evaluation.");
  const baselineEval = await evaluateRun(baseline, suite, { persist: true });
  const candidateEval = await evaluateRun(candidate, suite, { persist: true });
  const nextExp: InvestigationExperiment = {
    ...exp,
    evaluationRefs: [baselineEval.evaluation_run_id, candidateEval.evaluation_run_id],
    specification: { ...exp.specification, evaluationSuiteId: id, evaluationSuiteVersion: version },
    updatedAt: nowIso(),
    version: exp.version + 1,
    status: "evaluating",
  };
  return replaceExperiment(inv, nextExp, expectedVersion);
}

export async function verifyExperiment(
  investigationId: string,
  expectedVersion: number,
  experimentId: string,
): Promise<{ investigation: Investigation; verification: Awaited<ReturnType<typeof deriveVerificationRecord>> }> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp) throw new InvestigationError("not_found", "Experiment not found.", 404);
  if (exp.status === "cancelled" || exp.status === "failed" || exp.status === "unsupported" || exp.status === "blocked") {
    throw new InvestigationError("illegal_transition", `Cannot verify an experiment in status ${exp.status}.`);
  }
  if (!exp.candidateRunId) {
    throw new InvestigationError("insufficient_evidence", "Candidate association is required before verification.");
  }
  if (!exp.comparisonRef) {
    throw new InvestigationError("insufficient_evidence", "Comparison is required before verification.");
  }
  if (exp.evaluationRefs.length < 2) {
    throw new InvestigationError("insufficient_evidence", "Paired evaluations are required before verification.");
  }
  if (!canTransitionExperiment(exp.status, "verification_complete")) {
    throw new InvestigationError("illegal_transition", `Cannot change experiment status from ${exp.status} to verification_complete.`);
  }
  const verification = await deriveVerificationRecord({ investigation: inv, experimentId, claimType: "verified_improvement" });
  const nextExp: InvestigationExperiment = {
    ...bumpExperiment(exp, "verification_complete"),
    verificationRef: verification.id,
  };
  const nextInv: Investigation = {
    ...inv,
    workflowExperiments: inv.workflowExperiments.map((e) => e.id === nextExp.id ? nextExp : e),
    verificationRecords: [...inv.verificationRecords, verification],
    version: inv.version + 1,
    updatedAt: nowIso(),
    activity: [...inv.activity, {
      id: randomUUID(),
      investigationId: inv.id,
      type: "verification_recorded",
      at: nowIso(),
      refs: { experimentId, decision: verification.decision, verificationId: verification.id },
    }],
  };
  const saved = await saveInvestigation(nextInv, expectedVersion);
  return { investigation: saved, verification };
}

export async function curateRegressionFromExperiment(
  investigationId: string,
  expectedVersion: number,
  experimentId: string,
  datasetId: string,
  actor = "operator",
): Promise<Investigation> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp) throw new InvestigationError("not_found", "Experiment not found.", 404);
  const curated = await RegressionCaseCuration.curateFailureAsRegressionCase({
    runId: inv.baselineRunId,
    datasetId,
    caseName: `investigation:${inv.id}:experiment:${exp.id}`,
    failureCategory: "TASK_FAILURE",
    sourceIncident: inv.id,
    curatedBy: actor,
  });
  const nextExp: InvestigationExperiment = {
    ...exp,
    regressionRefs: [...exp.regressionRefs, curated.case_id],
    updatedAt: nowIso(),
    version: exp.version + 1,
  };
  return replaceExperiment({
    ...inv,
    regressionRefs: inv.regressionRefs.includes(curated.case_id) ? inv.regressionRefs : [...inv.regressionRefs, curated.case_id],
  }, nextExp, expectedVersion);
}

export async function cancelExperiment(investigationId: string, expectedVersion: number, experimentId: string): Promise<Investigation> {
  const inv = await readInvestigation(investigationId);
  const exp = inv.workflowExperiments.find((e) => e.id === experimentId);
  if (!exp) throw new InvestigationError("not_found", "Experiment not found.", 404);
  return replaceExperiment(inv, bumpExperiment(exp, "cancelled"), expectedVersion);
}

export { fingerprintCanonical };
