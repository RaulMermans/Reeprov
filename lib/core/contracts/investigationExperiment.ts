import { z } from "zod";
import { experimentMutationSchema } from "./lineage";

export const INVESTIGATION_EXPERIMENT_SCHEMA_VERSION = 1;
export const EXPERIMENT_MANIFEST_VERSION = 1;
export const VERIFICATION_ENGINE_VERSION = "s19.verification.1";
export const VERIFICATION_POLICY_VERSION = "improvement-claim-v1";
/** Scope of a verified improvement. Never implies universal agent correctness. */
export const VERIFICATION_SCOPE_LIMITATIONS =
  "Verification is scoped to the evaluated executions, mutation, assertions and policy. It is not universal agent correctness, causal proof beyond the experiment design, production safety from simulated tools, statistical significance, or general model superiority.";

export const experimentModeSchema = z.enum([
  "recorded_offline_replay",
  "strict_host_replay",
  "partial_host_replay",
  "controlled_checkpoint_fork",
  "independently_captured_candidate",
  "imported_candidate",
]);
export type ExperimentMode = z.infer<typeof experimentModeSchema>;

export const experimentStatusSchema = z.enum([
  "draft",
  "validating",
  "ready",
  "executing",
  "awaiting_host",
  "awaiting_evidence",
  "evidence_received",
  "comparing",
  "evaluating",
  "verification_complete",
  "blocked",
  "failed",
  "cancelled",
  "unsupported",
  "inconclusive",
]);
export type ExperimentStatus = z.infer<typeof experimentStatusSchema>;

export const sideEffectPolicySchema = z.enum([
  "non_destructive",
  "recorded_substitution",
  "blocked_simulated",
  "explicit_live",
]);
export type SideEffectPolicy = z.infer<typeof sideEffectPolicySchema>;

export const experimentSpecificationSchema = z.object({
  schemaVersion: z.number().int().default(1),
  investigationId: z.string(),
  baselineRunId: z.string(),
  hypothesisId: z.string().optional(),
  mode: experimentModeSchema,
  runtimeAdapterId: z.string().optional(),
  runtimeAdapterVersion: z.string().optional(),
  checkpointId: z.string().optional(),
  mutations: z.array(experimentMutationSchema).default([]),
  expectedInvariants: z.array(z.string()).default([]),
  evaluationSuiteId: z.string().optional(),
  evaluationSuiteVersion: z.number().int().positive().optional(),
  sideEffectPolicy: sideEffectPolicySchema.default("non_destructive"),
  timeoutMs: z.number().int().positive().default(600_000),
  budgetMs: z.number().int().positive().optional(),
  verificationCriteria: z.array(z.string()).default(["improvement_claim_v1"]),
  expectedEvidence: z.array(z.string()).default([]),
});
export type ExperimentSpecification = z.infer<typeof experimentSpecificationSchema>;

export const hostCorrelationSchema = z.object({
  experimentId: z.string(),
  projectId: z.string(),
  baselineRunId: z.string(),
  mode: experimentModeSchema,
  adapterId: z.string().optional(),
  checkpointId: z.string().optional(),
  candidateRunId: z.string().optional(),
  executionMode: experimentModeSchema.optional(),
  manifestVersion: z.number().int(),
  specFingerprint: z.string(),
  nonce: z.string(),
  consumedByRunId: z.string().optional(),
});
export type HostCorrelation = z.infer<typeof hostCorrelationSchema>;

export const investigationExperimentSchema = z.object({
  id: z.string(),
  schemaVersion: z.number().int().default(INVESTIGATION_EXPERIMENT_SCHEMA_VERSION),
  investigationId: z.string(),
  projectId: z.string(),
  baselineRunId: z.string(),
  candidateRunId: z.string().optional(),
  mode: experimentModeSchema,
  status: experimentStatusSchema,
  hypothesisRefs: z.array(z.string()).default([]),
  specification: experimentSpecificationSchema,
  specFingerprint: z.string(),
  executionRefs: z.array(z.string()).default([]),
  replayId: z.string().optional(),
  forkRunId: z.string().optional(),
  comparisonRef: z.string().optional(),
  evaluationRefs: z.array(z.string()).default([]),
  regressionRefs: z.array(z.string()).default([]),
  verificationRef: z.string().optional(),
  hostCorrelation: hostCorrelationSchema.optional(),
  hostCommand: z.string().optional(),
  /** controlled = host correlation + identity checks; descriptive = independently linked evidence. */
  candidateProvenance: z.enum(["controlled", "descriptive"]).optional(),
  failure: z.string().optional(),
  legacy: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().nonnegative().default(1),
});
export type InvestigationExperiment = z.infer<typeof investigationExperimentSchema>;

export const verificationDecisionSchema = z.enum([
  "VERIFIED_IMPROVEMENT",
  "NO_IMPROVEMENT",
  "REGRESSION_DETECTED",
  "INCONCLUSIVE",
  "INSUFFICIENT_EVIDENCE",
  "INCOMPATIBLE_EVIDENCE",
  "UNSAFE_EXPERIMENT",
  "STALE_VERIFICATION",
]);
export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;

export const verificationRecordSchema = z.object({
  id: z.string(),
  schemaVersion: z.number().int().default(1),
  engineVersion: z.string().default(VERIFICATION_ENGINE_VERSION),
  policyVersion: z.string().default(VERIFICATION_POLICY_VERSION),
  investigationId: z.string(),
  experimentId: z.string().optional(),
  claimType: z.string(),
  decision: verificationDecisionSchema,
  baselineRunId: z.string(),
  candidateRunId: z.string().optional(),
  evidenceRefs: z.array(z.object({
    kind: z.string(),
    id: z.string(),
    fingerprint: z.string().optional(),
    /** Who produced an uploaded replay or fork. A signature is attribution, not proof of the result. */
    attribution: z.object({
      status: z.enum(["SIGNED", "UNSIGNED", "SIGNATURE_NO_LONGER_VALID", "NOT_APPLICABLE"]),
      runner_name: z.string().optional(),
      key_id: z.string().optional(),
      key_revoked: z.object({ at: z.string(), reason: z.string() }).optional(),
    }).optional(),
  })).default([]),
  passedRequirements: z.array(z.string()).default([]),
  failedRequirements: z.array(z.string()).default([]),
  uncertainty: z.string().optional(),
  decidedAt: z.string(),
});
export type VerificationRecord = z.infer<typeof verificationRecordSchema>;

export const EXPERIMENT_STATUS_TRANSITIONS: Record<ExperimentStatus, ExperimentStatus[]> = {
  draft: ["validating", "cancelled"],
  validating: ["ready", "blocked", "unsupported", "failed", "cancelled"],
  ready: ["executing", "awaiting_host", "evidence_received", "cancelled", "unsupported"],
  executing: ["evidence_received", "failed", "awaiting_host", "awaiting_evidence"],
  awaiting_host: ["evidence_received", "failed", "cancelled", "awaiting_evidence"],
  awaiting_evidence: ["evidence_received", "failed", "cancelled"],
  evidence_received: ["comparing", "evaluating", "failed", "cancelled"],
  comparing: ["evaluating", "verification_complete", "failed", "inconclusive"],
  evaluating: ["verification_complete", "failed", "inconclusive"],
  verification_complete: [],
  blocked: ["validating", "cancelled", "draft"],
  failed: ["draft", "cancelled"],
  cancelled: [],
  unsupported: ["cancelled"],
  inconclusive: ["evaluating", "cancelled", "draft"],
};

export function canTransitionExperiment(from: ExperimentStatus, to: ExperimentStatus): boolean {
  if (from === to) return true;
  return EXPERIMENT_STATUS_TRANSITIONS[from].includes(to);
}
