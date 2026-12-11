import { z } from "zod";
import { failureCategorySchema } from "./taxonomy";
import {
  investigationExperimentSchema,
  verificationRecordSchema,
} from "./investigationExperiment";

export const INVESTIGATION_SCHEMA_VERSION = 1;
export const DEMO_INVESTIGATION_ID = "demo_investigation_incident_triage";

export const investigationStatusSchema = z.enum([
  "open",
  "investigating",
  "experimenting",
  "verifying",
  "resolved",
  "archived",
]);
export type InvestigationStatus = z.infer<typeof investigationStatusSchema>;

export const investigationSeveritySchema = z.enum(["low", "medium", "high", "critical"]);
export type InvestigationSeverity = z.infer<typeof investigationSeveritySchema>;

export const hypothesisStatusSchema = z.enum(["proposed", "supported", "rejected", "inconclusive"]);
export type HypothesisStatus = z.infer<typeof hypothesisStatusSchema>;

export const resolutionKindSchema = z.enum([
  "manual",
  "evidence_supported",
  "verified_improvement",
  "inconclusive",
  "cannot_reproduce",
]);
export type ResolutionKind = z.infer<typeof resolutionKindSchema>;

export const investigationVerificationSchema = z.enum([
  "unverified",
  "evidence_supported",
  "verified",
  "not_applicable",
]);
export type InvestigationVerification = z.infer<typeof investigationVerificationSchema>;

export const evidenceKindSchema = z.enum([
  "execution",
  "boundary",
  "model_call",
  "tool_call",
  "state_snapshot",
  "checkpoint",
  "artifact",
  "replay_result",
  "fork_result",
  "comparison",
  "evaluation_result",
  "regression_report",
]);
export type EvidenceKind = z.infer<typeof evidenceKindSchema>;

export const experimentKindSchema = z.enum([
  "linked_alternative",
  "controlled_candidate",
  "verified_replay",
  "verified_fork",
  "incomparable",
  "unverified_result",
  "offline_replay",
  "host_replay",
]);
export type ExperimentKind = z.infer<typeof experimentKindSchema>;

export const evidenceAvailabilitySchema = z.enum([
  "available",
  "missing",
  "deleted",
  "redacted",
  "partial",
  "changed",
  "inaccessible",
]);
export type EvidenceAvailability = z.infer<typeof evidenceAvailabilitySchema>;

export const hypothesisSchema = z.object({
  id: z.string(),
  statement: z.string().min(1),
  status: hypothesisStatusSchema,
  failureCategory: failureCategorySchema.optional(),
  evidenceRefs: z.array(z.string()).default([]),
  experimentRefs: z.array(z.string()).default([]),
  reason: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Hypothesis = z.infer<typeof hypothesisSchema>;

export const evidenceReferenceSchema = z.object({
  id: z.string(),
  kind: evidenceKindSchema,
  projectId: z.string(),
  sourceId: z.string(),
  runId: z.string().optional(),
  boundaryId: z.string().optional(),
  fingerprint: z.string().optional(),
  annotation: z.string().optional(),
  createdAt: z.string(),
});
export type EvidenceReference = z.infer<typeof evidenceReferenceSchema>;

export type ResolvedEvidence = EvidenceReference & {
  availability: EvidenceAvailability;
  currentFingerprint?: string;
};

export const experimentReferenceSchema = z.object({
  id: z.string(),
  kind: experimentKindSchema,
  baselineRunId: z.string(),
  candidateRunId: z.string().optional(),
  parentRunId: z.string().optional(),
  checkpointId: z.string().optional(),
  comparisonId: z.string().optional(),
  replayId: z.string().optional(),
  mutation: z.string().optional(),
  createdAt: z.string(),
});
export type ExperimentReference = z.infer<typeof experimentReferenceSchema>;

export const investigationResolutionSchema = z.object({
  kind: resolutionKindSchema,
  summary: z.string().min(1),
  hypothesisId: z.string().optional(),
  experimentId: z.string().optional(),
  evidenceIds: z.array(z.string()).default([]),
  remainingUncertainty: z.string().optional(),
  verificationStatus: investigationVerificationSchema,
  recordedAt: z.string(),
});
export type InvestigationResolution = z.infer<typeof investigationResolutionSchema>;

export const investigationActivitySchema = z.object({
  id: z.string(),
  investigationId: z.string(),
  type: z.string(),
  at: z.string(),
  actor: z.string().optional(),
  refs: z.record(z.string(), z.string()).optional(),
  change: z.record(z.string(), z.unknown()).optional(),
});
export type InvestigationActivity = z.infer<typeof investigationActivitySchema>;

export const investigationSchema = z.object({
  id: z.string(),
  schemaVersion: z.number().int(),
  projectId: z.string(),
  title: z.string().min(1),
  description: z.string().optional(),
  status: investigationStatusSchema,
  severity: investigationSeveritySchema.optional(),
  baselineRunId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().nonnegative(),
  hypotheses: z.array(hypothesisSchema).default([]),
  evidence: z.array(evidenceReferenceSchema).default([]),
  experiments: z.array(experimentReferenceSchema).default([]),
  evaluationRefs: z.array(z.string()).default([]),
  regressionRefs: z.array(z.string()).default([]),
  comparisonRefs: z.array(z.string()).default([]),
  workflowExperiments: z.array(investigationExperimentSchema).default([]),
  verificationRecords: z.array(verificationRecordSchema).default([]),
  resolution: investigationResolutionSchema.optional(),
  activity: z.array(investigationActivitySchema).default([]),
  fixture: z.boolean().optional(),
});
export type Investigation = z.infer<typeof investigationSchema>;

export const ALLOWED_STATUS_TRANSITIONS: Record<InvestigationStatus, InvestigationStatus[]> = {
  open: ["investigating", "experimenting", "verifying", "resolved", "archived"],
  investigating: ["open", "experimenting", "verifying", "resolved", "archived"],
  experimenting: ["investigating", "verifying", "resolved", "archived"],
  verifying: ["experimenting", "investigating", "resolved", "archived"],
  resolved: ["open", "archived"],
  archived: ["open"],
};

export function canTransitionStatus(from: InvestigationStatus, to: InvestigationStatus): boolean {
  if (from === to) return true;
  return ALLOWED_STATUS_TRANSITIONS[from].includes(to);
}
