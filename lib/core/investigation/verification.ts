import { randomUUID } from "node:crypto";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { hashPayload } from "@/lib/core/capture/hashing";
import { getRunComparison } from "@/lib/core/comparison/persistence";
import { assessImprovementClaim } from "@/lib/core/comparison/improvementClaim";
import { getEvaluationRun } from "@/lib/core/evals/persistence";
import { getReplayResult } from "@/lib/core/replay/persistence";
import { listRunnerKeys } from "@/lib/core/attestation/registry";
import { replayTrust, runTrust, type AttributionView } from "@/lib/core/trust/evidenceTrust";
import type { Investigation, ResolutionKind } from "../contracts/investigation";
import {
  VERIFICATION_ENGINE_VERSION,
  VERIFICATION_POLICY_VERSION,
  VERIFICATION_SCOPE_LIMITATIONS,
  type VerificationDecision,
  type VerificationRecord,
} from "../contracts/investigationExperiment";
import { fingerprintCanonical } from "./fingerprint";
import { InvestigationError } from "./errors";

function mapFailedToDecision(failed: string[]): VerificationDecision {
  if (failed.some((f) => f.startsWith("REGRESSION:"))) return "REGRESSION_DETECTED";
  if (failed.some((f) => f.startsWith("LIVE_SIDE_EFFECTS"))) return "UNSAFE_EXPERIMENT";
  if (failed.some((f) => f.startsWith("SUITE_MISMATCH") || f.startsWith("EVALUATION_TARGET_MISMATCH") || f.startsWith("NOT_A_RESUMED_FORK") || f.startsWith("UNKNOWN_EXPERIMENT") || f.startsWith("EXPERIMENT_NOT_ACTIVE") || f.startsWith("SIGNATURE_NO_LONGER_VALID"))) {
    return "INCOMPATIBLE_EVIDENCE";
  }
  if (failed.some((f) => f.startsWith("REPLAY_FIDELITY_UNKNOWN") || f.startsWith("EVALUATION_INCOMPLETE"))) {
    return "INSUFFICIENT_EVIDENCE";
  }
  if (failed.some((f) => f.startsWith("REPLAY_FIDELITY") || f.startsWith("DESCRIPTIVE_") || f.startsWith("NOT_A_CONTROLLED"))) {
    return "INCONCLUSIVE";
  }
  return "NO_IMPROVEMENT";
}

const shownAttribution = ({ status, runner_name, key_id, key_revoked }: AttributionView) => ({ status, runner_name, key_id, key_revoked });

export async function deriveVerificationRecord(input: {
  investigation: Investigation;
  experimentId?: string;
  comparisonId?: string;
  baselineEvalId?: string;
  candidateEvalId?: string;
  replayId?: string;
  claimType?: string;
}): Promise<VerificationRecord> {
  const inv = input.investigation;
  if (input.experimentId && !inv.workflowExperiments.some((e) => e.id === input.experimentId)) {
    return record(inv, "INCOMPATIBLE_EVIDENCE", input.claimType, undefined, input.experimentId, [], ["UNKNOWN_EXPERIMENT"]);
  }
  const experiment = inv.workflowExperiments.find((e) => e.id === input.experimentId)
    ?? (input.experimentId ? undefined : inv.workflowExperiments.at(-1));
  if (experiment?.status === "cancelled" || experiment?.status === "failed") {
    return record(inv, "INCOMPATIBLE_EVIDENCE", input.claimType, experiment.candidateRunId, experiment.id, [], ["EXPERIMENT_NOT_ACTIVE"]);
  }
  const comparisonId = input.comparisonId ?? experiment?.comparisonRef ?? inv.comparisonRefs[0];
  const replayId = input.replayId ?? experiment?.replayId;
  const candidateRunId = experiment?.candidateRunId ?? inv.experiments.find((e) => e.candidateRunId)?.candidateRunId;
  const baseline = await getCanonicalRun(inv.baselineRunId);
  if (!baseline) {
    return record(inv, "INSUFFICIENT_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["MISSING_BASELINE"]);
  }
  if (!candidateRunId) {
    return record(inv, "INSUFFICIENT_EVIDENCE", input.claimType, undefined, experiment?.id, [], ["MISSING_CANDIDATE"]);
  }
  const candidate = await getCanonicalRun(candidateRunId);
  if (!candidate) {
    return record(inv, "INSUFFICIENT_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["MISSING_CANDIDATE_ARTIFACT"]);
  }
  if (baseline.identity.project_id !== inv.projectId || candidate.identity.project_id !== inv.projectId) {
    return record(inv, "INCOMPATIBLE_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["CROSS_PROJECT_EXECUTION"]);
  }
  if (!comparisonId) {
    return record(inv, "INSUFFICIENT_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["MISSING_COMPARISON"]);
  }
  const comparison = await getRunComparison(comparisonId);
  if (!comparison) {
    return record(inv, "INSUFFICIENT_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["MISSING_COMPARISON_ARTIFACT"]);
  }
  if (comparison.project_id && comparison.project_id !== inv.projectId) {
    return record(inv, "INCOMPATIBLE_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["CROSS_PROJECT_COMPARISON"]);
  }
  if (comparison.baseline_run_id !== inv.baselineRunId || comparison.candidate_run_id !== candidateRunId) {
    return record(inv, "INCOMPATIBLE_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["COMPARISON_IDENTITY_MISMATCH"]);
  }

  const evalIds = [
    input.baselineEvalId,
    input.candidateEvalId,
    ...(experiment?.evaluationRefs ?? []),
    ...inv.evaluationRefs,
  ].filter((id, i, arr): id is string => Boolean(id) && arr.indexOf(id) === i);

  const evals = [];
  for (const id of evalIds) {
    const ev = await getEvaluationRun(id);
    if (ev) evals.push(ev);
  }
  const baselineEvaluation = evals.find((e) => e.target_run_ids.includes(inv.baselineRunId));
  const candidateEvaluation = evals.find((e) => e.target_run_ids.includes(candidateRunId));
  if (!baselineEvaluation || !candidateEvaluation) {
    return record(inv, "INSUFFICIENT_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["MISSING_PAIRED_EVALUATIONS"]);
  }
  if (baselineEvaluation.suite_id !== candidateEvaluation.suite_id || baselineEvaluation.suite_version !== candidateEvaluation.suite_version) {
    return record(inv, "INCOMPATIBLE_EVIDENCE", input.claimType, candidateRunId, experiment?.id, [], ["EVALUATION_SUITE_MISMATCH"]);
  }

  const replay = replayId ? await getReplayResult(replayId) : undefined;
  const claim = assessImprovementClaim({
    baseline,
    candidate,
    comparison,
    baselineEvaluation,
    candidateEvaluation,
    baselineReplay: replay ?? undefined,
  });
  const failed = [...claim.failed_conditions];
  if (experiment && experiment.candidateProvenance === "descriptive") {
    failed.push("DESCRIPTIVE_CANDIDATE_NOT_CONTROLLED");
  }
  if (experiment && (experiment.mode === "independently_captured_candidate" || experiment.mode === "imported_candidate")) {
    failed.push("NOT_A_CONTROLLED_EXPERIMENT");
  }
  const keys = await listRunnerKeys(inv.projectId);
  const replayAttribution = replay ? shownAttribution(replayTrust(replay, keys).attribution) : undefined;
  const forkAttribution = shownAttribution(runTrust(candidate, keys, true).attribution);
  if (replayAttribution?.status === "SIGNATURE_NO_LONGER_VALID" || forkAttribution.status === "SIGNATURE_NO_LONGER_VALID") {
    failed.push("SIGNATURE_NO_LONGER_VALID: a stored runner result is not what its runner signed.");
  }
  const decision: VerificationDecision = claim.verdict === "IMPROVEMENT_VERIFIED" && failed.length === 0
    ? "VERIFIED_IMPROVEMENT"
    : mapFailedToDecision(failed.length ? failed : claim.failed_conditions);
  const evidenceRefs: VerificationRecord["evidenceRefs"] = [
    { kind: "execution", id: baseline.identity.run_id, fingerprint: fingerprintCanonical(baseline) },
    { kind: "execution", id: candidate.identity.run_id, fingerprint: fingerprintCanonical(candidate) },
    {
      kind: "comparison",
      id: comparison.comparison_id,
      fingerprint: hashPayload({
        comparison_id: comparison.comparison_id,
        baseline_run_id: comparison.baseline_run_id,
        candidate_run_id: comparison.candidate_run_id,
        first_meaningful_divergence: comparison.first_meaningful_divergence,
        verdict: comparison.verdict,
      }),
    },
    {
      kind: "evaluation_result",
      id: baselineEvaluation.evaluation_run_id,
      fingerprint: hashPayload({
        evaluation_run_id: baselineEvaluation.evaluation_run_id,
        suite_id: baselineEvaluation.suite_id,
        suite_version: baselineEvaluation.suite_version,
        target_run_ids: baselineEvaluation.target_run_ids,
        summary: baselineEvaluation.summary,
      }),
    },
    {
      kind: "evaluation_result",
      id: candidateEvaluation.evaluation_run_id,
      fingerprint: hashPayload({
        evaluation_run_id: candidateEvaluation.evaluation_run_id,
        suite_id: candidateEvaluation.suite_id,
        suite_version: candidateEvaluation.suite_version,
        target_run_ids: candidateEvaluation.target_run_ids,
        summary: candidateEvaluation.summary,
      }),
    },
    {
      kind: "evaluation_suite",
      id: `${baselineEvaluation.suite_id}@${baselineEvaluation.suite_version}`,
      fingerprint: hashPayload({ suite_id: baselineEvaluation.suite_id, suite_version: baselineEvaluation.suite_version }),
    },
  ];
  if (experiment) {
    evidenceRefs.push({ kind: "experiment_spec", id: experiment.id, fingerprint: experiment.specFingerprint });
    if (experiment.specification.checkpointId) {
      evidenceRefs.push({ kind: "checkpoint", id: experiment.specification.checkpointId, fingerprint: experiment.specFingerprint });
    }
  }
  if (replay) {
    evidenceRefs.push({
      kind: "replay_result",
      id: replay.replay_id,
      fingerprint: hashPayload({
        replay_id: replay.replay_id,
        source_run_id: replay.source_run_id,
        verification: replay.verification,
        status: replay.status,
      }),
      attribution: replayAttribution,
    });
  }
  if (experiment?.forkRunId) {
    evidenceRefs.push({ kind: "fork_result", id: experiment.forkRunId, fingerprint: fingerprintCanonical(candidate), attribution: forkAttribution });
  }
  for (const regressionId of experiment?.regressionRefs ?? inv.regressionRefs) {
    evidenceRefs.push({ kind: "regression", id: regressionId, fingerprint: regressionId });
  }
  evidenceRefs.push({
    kind: "verification_policy",
    id: VERIFICATION_POLICY_VERSION,
    fingerprint: hashPayload({ engine: VERIFICATION_ENGINE_VERSION, policy: VERIFICATION_POLICY_VERSION }),
  });
  return {
    id: `ver_${randomUUID().slice(0, 12)}`,
    schemaVersion: 1,
    engineVersion: VERIFICATION_ENGINE_VERSION,
    policyVersion: VERIFICATION_POLICY_VERSION,
    investigationId: inv.id,
    experimentId: experiment?.id,
    claimType: input.claimType ?? "verified_improvement",
    decision,
    baselineRunId: inv.baselineRunId,
    candidateRunId,
    evidenceRefs,
    passedRequirements: decision === "VERIFIED_IMPROVEMENT" ? ["improvement_claim_v1"] : [],
    failedRequirements: failed.length ? failed : claim.failed_conditions,
    uncertainty: VERIFICATION_SCOPE_LIMITATIONS,
    decidedAt: new Date().toISOString(),
  };
}

function record(
  inv: Investigation,
  decision: VerificationDecision,
  claimType: string | undefined,
  candidateRunId: string | undefined,
  experimentId: string | undefined,
  passed: string[],
  failed: string[],
): VerificationRecord {
  return {
    id: `ver_${randomUUID().slice(0, 12)}`,
    schemaVersion: 1,
    engineVersion: VERIFICATION_ENGINE_VERSION,
    policyVersion: VERIFICATION_POLICY_VERSION,
    investigationId: inv.id,
    experimentId,
    claimType: claimType ?? "verified_improvement",
    decision,
    baselineRunId: inv.baselineRunId,
    candidateRunId,
    evidenceRefs: [],
    passedRequirements: passed,
    failedRequirements: failed,
    decidedAt: new Date().toISOString(),
  };
}

export function investigationStatusFromDecision(decision: VerificationDecision): "verified" | "evidence_supported" | "unverified" | "not_applicable" {
  if (decision === "VERIFIED_IMPROVEMENT") return "verified";
  if (decision === "INCONCLUSIVE" || decision === "STALE_VERIFICATION") return "unverified";
  if (decision === "NO_IMPROVEMENT" || decision === "REGRESSION_DETECTED") return "evidence_supported";
  return "unverified";
}

export async function auditStoredResolution(inv: Investigation): Promise<{
  classification: "current" | "stale" | "legacy_unverified" | "requires_revalidation" | "manual";
  current?: VerificationRecord;
}> {
  if (!inv.resolution) return { classification: "manual" };
  if (inv.resolution.kind === "manual") return { classification: "manual" };
  if (inv.resolution.kind !== "verified_improvement") {
    return { classification: inv.resolution.verificationStatus === "verified" ? "legacy_unverified" : "current" };
  }
  const current = await deriveVerificationRecord({ investigation: inv, claimType: "revalidation" });
  if (inv.resolution.verificationStatus === "verified" && current.decision !== "VERIFIED_IMPROVEMENT") {
    return { classification: "requires_revalidation", current };
  }
  const last = inv.verificationRecords.filter((r) => r.claimType !== "revalidation").at(-1);
  if (inv.resolution.verificationStatus === "verified" && (!last || last.engineVersion !== VERIFICATION_ENGINE_VERSION || last.evidenceRefs.some((r) => !r.fingerprint))) {
    return { classification: "requires_revalidation", current: current ? { ...current, uncertainty: "legacy_record_lacks_verification_provenance" } : current };
  }
  if (last && last.decision === "VERIFIED_IMPROVEMENT") {
    const stale = current.decision !== "VERIFIED_IMPROVEMENT"
      || current.evidenceRefs.some((ref) => {
        const recorded = last.evidenceRefs.find((r) => r.kind === ref.kind && r.id === ref.id);
        return recorded?.fingerprint !== undefined && recorded.fingerprint !== ref.fingerprint;
      });
    if (stale) return { classification: "stale", current: { ...current, decision: "STALE_VERIFICATION" } };
  }
  return { classification: "current", current };
}

export async function requireVerifiedImprovement(inv: Investigation, kind: ResolutionKind, experimentId?: string): Promise<VerificationRecord | undefined> {
  if (kind !== "verified_improvement") return undefined;
  const record = await deriveVerificationRecord({ investigation: inv, experimentId, claimType: "verified_improvement" });
  if (record.decision !== "VERIFIED_IMPROVEMENT") {
    throw new InvestigationError(
      "unverified_claim",
      `Verified improvement rejected (${record.decision}): ${record.failedRequirements.join("; ") || "authoritative evidence is insufficient."}`,
    );
  }
  return record;
}
