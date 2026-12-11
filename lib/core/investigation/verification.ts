import { randomUUID } from "node:crypto";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getRunComparison } from "@/lib/core/comparison/persistence";
import { assessImprovementClaim } from "@/lib/core/comparison/improvementClaim";
import { getEvaluationRun } from "@/lib/core/evals/persistence";
import { getReplayResult } from "@/lib/core/replay/persistence";
import type { Investigation, ResolutionKind } from "../contracts/investigation";
import {
  VERIFICATION_ENGINE_VERSION,
  VERIFICATION_POLICY_VERSION,
  type VerificationDecision,
  type VerificationRecord,
} from "../contracts/investigationExperiment";
import { fingerprintCanonical } from "./fingerprint";
import { InvestigationError } from "./errors";

function mapFailedToDecision(failed: string[]): VerificationDecision {
  if (failed.some((f) => f.startsWith("REGRESSION:"))) return "REGRESSION_DETECTED";
  if (failed.some((f) => f.startsWith("LIVE_SIDE_EFFECTS"))) return "UNSAFE_EXPERIMENT";
  if (failed.some((f) => f.startsWith("SUITE_MISMATCH") || f.startsWith("EVALUATION_TARGET_MISMATCH") || f.startsWith("NOT_A_RESUMED_FORK"))) {
    return "INCOMPATIBLE_EVIDENCE";
  }
  if (failed.some((f) => f.startsWith("REPLAY_FIDELITY_UNKNOWN") || f.startsWith("EVALUATION_INCOMPLETE"))) {
    return "INSUFFICIENT_EVIDENCE";
  }
  if (failed.some((f) => f.startsWith("REPLAY_FIDELITY"))) return "INCONCLUSIVE";
  return "NO_IMPROVEMENT";
}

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
  const experiment = inv.workflowExperiments.find((e) => e.id === input.experimentId)
    ?? inv.workflowExperiments.at(-1);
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
  const decision: VerificationDecision = claim.verdict === "IMPROVEMENT_VERIFIED"
    ? "VERIFIED_IMPROVEMENT"
    : mapFailedToDecision(claim.failed_conditions);
  const evidenceRefs = [
    { kind: "execution", id: baseline.identity.run_id, fingerprint: fingerprintCanonical(baseline) },
    { kind: "execution", id: candidate.identity.run_id, fingerprint: fingerprintCanonical(candidate) },
    { kind: "comparison", id: comparison.comparison_id },
    { kind: "evaluation_result", id: baselineEvaluation.evaluation_run_id },
    { kind: "evaluation_result", id: candidateEvaluation.evaluation_run_id },
  ];
  if (replay) evidenceRefs.push({ kind: "replay_result", id: replay.replay_id });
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
    passedRequirements: claim.verdict === "IMPROVEMENT_VERIFIED" ? ["improvement_claim_v1"] : [],
    failedRequirements: claim.failed_conditions,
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
  if (last && last.decision === "VERIFIED_IMPROVEMENT") {
    const stale = current.decision !== "VERIFIED_IMPROVEMENT"
      || current.evidenceRefs.some((ref, i) => last.evidenceRefs[i] && last.evidenceRefs[i]?.fingerprint && last.evidenceRefs[i]?.fingerprint !== ref.fingerprint);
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
