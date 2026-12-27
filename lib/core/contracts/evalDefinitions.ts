/**
 * Eval Studio Contracts — Definitions, Suites, Datasets, and Evaluation Runs.
 *
 * Implements authoritative, versioned, immutable evaluation contracts.
 * Evaluator adapters evaluate agent artifacts against EvalDefinitions,
 * producing canonical EvalResults.
 */

import { z } from "zod";
import { evalFamilySchema, graderTypeSchema, evalSeveritySchema, evalResultSchema, type EvalFamily, type GraderType, type EvalSeverity, type EvalResult } from "./evals";
import { hashPayload } from "../capture/hashing";

export const CANONICAL_EVAL_DEFINITION_SCHEMA_VERSION = "1.0.0";

// ── Target Scopes ───────────────────────────────────────────────────────────

export const evalTargetScopeSchema = z.enum([
  "RUN",
  "STEP",
  "MODEL_CALL",
  "TOOL_CALL",
  "RETRIEVAL",
  "CONTEXT",
  "MEMORY",
  "ARTIFACT",
  "COMPARISON",
]);

export type EvalTargetScope = z.infer<typeof evalTargetScopeSchema>;

// ── Eval Definition ─────────────────────────────────────────────────────────

export const evalDefinitionSchema = z.object({
  eval_definition_id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  family: evalFamilySchema,
  version: z.number().int().positive(),
  target_scope: evalTargetScopeSchema,
  grader_type: graderTypeSchema,
  metric: z.string().optional(),
  score_range: z.object({
    min: z.number(),
    max: z.number(),
  }).optional(),
  threshold: z.number().optional(),
  severity: evalSeveritySchema.default("fail"),
  required: z.boolean().default(true),
  grader_config: z.record(z.string(), z.unknown()).default({}),
  evidence_requirements: z.array(z.string()).default([]),
  created_at: z.string(),
  created_by: z.string().optional(),
  content_hash: z.string(),
  status: z.enum(["active", "deprecated", "draft"]).default("active"),
});

export type EvalDefinition = z.infer<typeof evalDefinitionSchema>;

/** What an evaluation measures: names, descriptions and timestamps do not change a verdict. */
const measured = ({ created_at: _at, created_by: _by, content_hash: _hash, description: _text, name: _name, status: _status, ...rest }: EvalDefinition) => rest;

/** Identifies what a suite version measures. Computed from the content, never read from the record. */
export const suiteFingerprint = (suite: Omit<EvalSuite, "content_hash">): string => hashPayload({
  definitions: suite.definitions.map(measured),
  required: suite.required_eval_ids,
  optional: suite.optional_eval_ids,
  policy: suite.pass_policy,
});

/**
 * Computes deterministic content hash for an eval definition (excluding the hash itself).
 */
export function computeEvalDefinitionHash(
  def: Omit<EvalDefinition, "content_hash">
): string {
  return hashPayload({
    eval_definition_id: def.eval_definition_id,
    name: def.name,
    family: def.family,
    version: def.version,
    target_scope: def.target_scope,
    grader_type: def.grader_type,
    metric: def.metric,
    threshold: def.threshold,
    severity: def.severity,
    required: def.required,
    grader_config: def.grader_config,
    evidence_requirements: def.evidence_requirements,
  });
}

// ── Eval Suite Pass Policy ──────────────────────────────────────────────────

export const evalSuitePassPolicySchema = z.object({
  mode: z.enum(["ALL_REQUIRED_PASS", "WEIGHTED_SCORE"]).default("ALL_REQUIRED_PASS"),
  minimum_weighted_score: z.number().min(0).max(1).optional(),
  weights: z.record(z.string(), z.number()).optional(),
  critical_eval_ids: z.array(z.string()).default([]),
});

export type EvalSuitePassPolicy = z.infer<typeof evalSuitePassPolicySchema>;

// ── Eval Suite ──────────────────────────────────────────────────────────────

export const evalSuiteSchema = z.object({
  suite_id: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  description: z.string().optional(),
  definitions: z.array(evalDefinitionSchema).default([]),
  required_eval_ids: z.array(z.string()).default([]),
  optional_eval_ids: z.array(z.string()).default([]),
  pass_policy: evalSuitePassPolicySchema,
  created_at: z.string(),
  content_hash: z.string(),
  /** The only project that may use it. Without one, every project may. */
  project_id: z.string().optional(),
});

export type EvalSuite = z.infer<typeof evalSuiteSchema>;

export const computeEvalSuiteHash = suiteFingerprint;

// ── Eval Case ───────────────────────────────────────────────────────────────

export const evalCaseSchema = z.object({
  case_id: z.string(),
  name: z.string(),
  input: z.unknown(),
  input_ref: z.string().optional(),
  expected: z.unknown().optional(),
  constraints: z.record(z.string(), z.unknown()).optional(),
  source_run_id: z.string().optional(),
  source_checkpoint_id: z.string().optional(),
  artifact_refs: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type EvalCase = z.infer<typeof evalCaseSchema>;

// ── Eval Dataset ────────────────────────────────────────────────────────────

/**
 * RELEASED never changes again. DRAFT can, and supports no release decision.
 * A record without a state was stored before versions were immutable: it stays
 * readable, takes no changes, and must be released before a gate can use it.
 */
export const datasetStateSchema = z.enum(["DRAFT", "RELEASED"]);

export const evalDatasetSchema = z.object({
  dataset_id: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  description: z.string().optional(),
  cases: z.array(evalCaseSchema).default([]),
  created_at: z.string(),
  source: z.string().optional(),
  /** Fingerprint of the cases, computed by the server. */
  content_hash: z.string(),
  /** The only project that may use it. Without one, every project may. */
  project_id: z.string().optional(),
  state: datasetStateSchema.optional(),
  released_at: z.string().optional(),
  /** The version whose cases this one started from. */
  based_on_version: z.number().int().positive().optional(),
});

export type EvalDataset = z.infer<typeof evalDatasetSchema>;

/** The same cases have the same fingerprint, in any order and under any version. */
export function computeEvalDatasetHash(dataset: { cases: EvalCase[] }): string {
  return hashPayload([...dataset.cases].sort((a, b) => (a.case_id < b.case_id ? -1 : a.case_id > b.case_id ? 1 : 0)));
}

// ── Evaluation Run ──────────────────────────────────────────────────────────

export const evaluationRunStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "PARTIAL",
  "FAILED",
  "CANCELLED",
  "BUDGET_EXCEEDED",
]);

export type EvaluationRunStatus = z.infer<typeof evaluationRunStatusSchema>;

export const evaluationSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  missing_evidence: z.number().int().nonnegative(),
  pass_rate: z.number().min(0).max(1),
  weighted_score: z.number().optional(),
  suite_verdict: z.enum(["PASSED", "FAILED"]),
  verdict_reason: z.string(),
  critical_failures: z.array(z.string()).default([]),
});

export type EvaluationSummary = z.infer<typeof evaluationSummarySchema>;

/** One run as it was when it was graded. */
export const gradedRunSchema = z.object({
  run_id: z.string(),
  case_id: z.string().optional(),
  evidence_fingerprint: z.string(),
});
export type GradedRun = z.infer<typeof gradedRunSchema>;

/** Exactly what an evaluation read. Absent on evaluations stored before Sprint 32. */
export const evaluationInputsSchema = z.object({
  suite_fingerprint: z.string(),
  dataset_fingerprint: z.string().optional(),
  runs: z.array(gradedRunSchema),
});
export type EvaluationInputs = z.infer<typeof evaluationInputsSchema>;

export const evaluationRunSchema = z.object({
  evaluation_run_id: z.string(),
  suite_id: z.string(),
  suite_version: z.number().int().positive(),
  dataset_id: z.string().optional(),
  dataset_version: z.number().int().positive().optional(),
  target_run_ids: z.array(z.string()),
  status: evaluationRunStatusSchema,
  started_at: z.string(),
  completed_at: z.string().optional(),
  results: z.array(evalResultSchema).default([]),
  summary: evaluationSummarySchema,
  cost_usd: z.number().nonnegative().default(0),
  duration_ms: z.number().nonnegative().default(0),
  errors: z.array(z.string()).default([]),
  evaluated_artifact: z.custom<any>().optional(),
  inputs: evaluationInputsSchema.optional(),
  /** The project of the graded runs. Absent on evaluations stored before Sprint 32. */
  project_id: z.string().optional(),
});

export type EvaluationRun = z.infer<typeof evaluationRunSchema>;
