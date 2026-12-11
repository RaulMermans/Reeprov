import { randomUUID } from "node:crypto";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getRunComparison } from "@/lib/core/comparison/persistence";
import { getEvaluationRun } from "@/lib/core/evals/persistence";
import { getRegressionReport } from "@/lib/core/regression/persistence";
import { getReplayResult } from "@/lib/core/replay/persistence";
import { getRunStore } from "@/lib/db/getStores";
import { ProjectStore } from "@/lib/projects/projectStore";
import {
  canTransitionStatus,
  DEMO_INVESTIGATION_ID,
  INVESTIGATION_SCHEMA_VERSION,
  investigationSchema,
  type EvidenceKind,
  type EvidenceReference,
  type ExperimentKind,
  type Hypothesis,
  type Investigation,
  type InvestigationActivity,
  type InvestigationResolution,
  type InvestigationStatus,
  type ResolutionKind,
  type ResolvedEvidence,
} from "../contracts/investigation";
import { fingerprintCanonical, fingerprintsMatch } from "./fingerprint";
import { getInvestigation, InvestigationConcurrencyError, listInvestigations, saveInvestigation } from "./persistence";
import { InvestigationError } from "./errors";
import {
  assertBoundary,
  assertComparisonForProject,
  assertEvaluationForProject,
  assertProjectRun,
  assertRegressionForProject,
  assertReplay,
} from "./references";
import { auditStoredResolution, requireVerifiedImprovement } from "./verification";

export { InvestigationConcurrencyError, DEMO_INVESTIGATION_ID, InvestigationError };

function nowIso(): string {
  return new Date().toISOString();
}

function activity(
  investigationId: string,
  type: string,
  actor: string | undefined,
  refs?: Record<string, string>,
  change?: Record<string, unknown>,
): InvestigationActivity {
  return {
    id: randomUUID(),
    investigationId,
    type,
    at: nowIso(),
    actor,
    refs,
    change,
  };
}

function bump(inv: Investigation, event: InvestigationActivity): Investigation {
  return {
    ...inv,
    version: inv.version + 1,
    updatedAt: event.at,
    activity: [...inv.activity, event],
  };
}

export async function createInvestigation(input: {
  projectId: string;
  baselineRunId: string;
  title?: string;
  description?: string;
  actor?: string;
  fixture?: boolean;
}): Promise<Investigation> {
  const project = await ProjectStore.getProject(input.projectId);
  if (!project) throw new InvestigationError("unknown_project", "Project not found.", 404);
  const run = await getRunStore().getRun(input.baselineRunId);
  const canonical = await getCanonicalRun(input.baselineRunId);
  if (!run && !canonical) throw new InvestigationError("unknown_run", "Baseline execution not found.", 404);
  const projectId = run?.runRecord.project_id ?? canonical?.identity.project_id;
  if (projectId !== input.projectId) {
    throw new InvestigationError("cross_project", "Execution does not belong to this project.", 403);
  }
  const title = (input.title ?? "").trim()
    || `Investigation of ${run?.runRecord.summary || input.baselineRunId}`;
  const createdAt = nowIso();
  const id = input.fixture ? DEMO_INVESTIGATION_ID : `inv_${randomUUID().slice(0, 12)}`;
  const fingerprint = canonical ? fingerprintCanonical(canonical) : undefined;
  const inv: Investigation = investigationSchema.parse({
    id,
    schemaVersion: INVESTIGATION_SCHEMA_VERSION,
    projectId: input.projectId,
    title,
    description: input.description,
    status: "open",
    baselineRunId: input.baselineRunId,
    createdAt,
    updatedAt: createdAt,
    version: 1,
    hypotheses: [],
    evidence: [{
      id: `ev_${randomUUID().slice(0, 10)}`,
      kind: "execution",
      projectId: input.projectId,
      sourceId: input.baselineRunId,
      runId: input.baselineRunId,
      fingerprint,
      createdAt,
    }],
    experiments: [],
    evaluationRefs: [],
    regressionRefs: [],
    comparisonRefs: [],
    activity: [],
    fixture: input.fixture,
  });
  inv.activity.push(activity(id, "investigation_created", input.actor, { baselineRunId: input.baselineRunId }));
  inv.activity.push(activity(id, "baseline_attached", input.actor, { runId: input.baselineRunId }));
  return saveInvestigation(inv);
}

export async function listInvestigationsFor(filter: Parameters<typeof listInvestigations>[0]) {
  return listInvestigations(filter);
}

export async function readInvestigation(id: string): Promise<Investigation> {
  const inv = await getInvestigation(id);
  if (!inv) throw new InvestigationError("not_found", "Investigation not found.", 404);
  return inv;
}

async function mutate(
  id: string,
  expectedVersion: number,
  actor: string | undefined,
  fn: (inv: Investigation) => Investigation,
): Promise<Investigation> {
  const current = await getInvestigation(id);
  if (!current) throw new InvestigationError("not_found", "Investigation not found.", 404);
  if (current.version !== expectedVersion) {
    throw new InvestigationConcurrencyError(current.version);
  }
  const next = fn(current);
  return saveInvestigation(next, expectedVersion);
}

export async function updateMetadata(
  id: string,
  expectedVersion: number,
  patch: { title?: string; description?: string; severity?: Investigation["severity"] },
  actor?: string,
): Promise<Investigation> {
  return mutate(id, expectedVersion, actor, (inv) => {
    const next = bump(inv, activity(id, "metadata_updated", actor, undefined, patch as Record<string, unknown>));
    return {
      ...next,
      title: patch.title?.trim() || inv.title,
      description: patch.description ?? inv.description,
      severity: patch.severity ?? inv.severity,
    };
  });
}

export async function changeStatus(
  id: string,
  expectedVersion: number,
  status: InvestigationStatus,
  actor?: string,
): Promise<Investigation> {
  return mutate(id, expectedVersion, actor, (inv) => {
    if (!canTransitionStatus(inv.status, status)) {
      throw new InvestigationError("illegal_transition", `Cannot change status from ${inv.status} to ${status}.`);
    }
    const type = status === "archived" ? "investigation_archived" : "status_changed";
    return { ...bump(inv, activity(id, type, actor, undefined, { from: inv.status, to: status })), status };
  });
}

export async function addHypothesis(
  id: string,
  expectedVersion: number,
  input: { statement: string; failureCategory?: Hypothesis["failureCategory"] },
  actor?: string,
): Promise<Investigation> {
  const statement = input.statement.trim();
  if (!statement) throw new InvestigationError("invalid", "Hypothesis statement is required.");
  return mutate(id, expectedVersion, actor, (inv) => {
    const h: Hypothesis = {
      id: `hyp_${randomUUID().slice(0, 10)}`,
      statement,
      status: "proposed",
      failureCategory: input.failureCategory,
      evidenceRefs: [],
      experimentRefs: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    return {
      ...bump(inv, activity(id, "hypothesis_added", actor, { hypothesisId: h.id })),
      hypotheses: [...inv.hypotheses, h],
    };
  });
}

export async function updateHypothesis(
  id: string,
  expectedVersion: number,
  hypothesisId: string,
  patch: { status?: Hypothesis["status"]; reason?: string; evidenceRefs?: string[]; experimentRefs?: string[] },
  actor?: string,
): Promise<Investigation> {
  return mutate(id, expectedVersion, actor, (inv) => {
    const idx = inv.hypotheses.findIndex((h) => h.id === hypothesisId);
    if (idx < 0) throw new InvestigationError("not_found", "Hypothesis not found.", 404);
    const prev = inv.hypotheses[idx]!;
    const nextH: Hypothesis = {
      ...prev,
      ...patch,
      updatedAt: nowIso(),
    };
    const hypotheses = [...inv.hypotheses];
    hypotheses[idx] = nextH;
    return {
      ...bump(inv, activity(id, "hypothesis_status_changed", actor, { hypothesisId }, {
        from: prev.status,
        to: nextH.status,
        reason: patch.reason,
      })),
      hypotheses,
    };
  });
}

async function assertProjectObject(projectId: string, runId?: string): Promise<void> {
  if (!runId) return;
  await assertProjectRun(projectId, runId);
}

export async function attachEvidence(
  id: string,
  expectedVersion: number,
  input: {
    kind: EvidenceKind;
    sourceId: string;
    runId?: string;
    boundaryId?: string;
    annotation?: string;
  },
  actor?: string,
): Promise<Investigation> {
  const current = await getInvestigation(id);
  if (!current) throw new InvestigationError("not_found", "Investigation not found.", 404);
  if (current.version !== expectedVersion) throw new InvestigationConcurrencyError(current.version);
  await assertProjectObject(current.projectId, input.runId ?? (input.kind === "execution" ? input.sourceId : undefined));
  const runId = input.runId ?? (input.kind === "execution" ? input.sourceId : undefined);
  if (input.boundaryId && runId && await getCanonicalRun(runId)) {
    await assertBoundary(runId, input.boundaryId);
  }
  let fingerprint: string | undefined;
  if (runId) {
    const canonical = await getCanonicalRun(runId);
    if (canonical) fingerprint = fingerprintCanonical(canonical);
  }
  const ref: EvidenceReference = {
    id: `ev_${randomUUID().slice(0, 10)}`,
    kind: input.kind,
    projectId: current.projectId,
    sourceId: input.sourceId,
    runId,
    boundaryId: input.boundaryId,
    fingerprint,
    annotation: input.annotation,
    createdAt: nowIso(),
  };
  const next = {
    ...bump(current, activity(id, "evidence_pinned", actor, { evidenceId: ref.id, sourceId: input.sourceId })),
    evidence: [...current.evidence, ref],
  };
  return saveInvestigation(next, expectedVersion);
}

export async function removeEvidence(
  id: string,
  expectedVersion: number,
  evidenceId: string,
  actor?: string,
): Promise<Investigation> {
  return mutate(id, expectedVersion, actor, (inv) => ({
    ...bump(inv, activity(id, "evidence_reference_removed", actor, { evidenceId })),
    evidence: inv.evidence.filter((e) => e.id !== evidenceId),
  }));
}

export async function attachExperiment(
  id: string,
  expectedVersion: number,
  input: {
    kind: ExperimentKind;
    candidateRunId?: string;
    parentRunId?: string;
    checkpointId?: string;
    comparisonId?: string;
    replayId?: string;
    mutation?: string;
  },
  actor?: string,
): Promise<Investigation> {
  const current = await getInvestigation(id);
  if (!current) throw new InvestigationError("not_found", "Investigation not found.", 404);
  if (current.version !== expectedVersion) throw new InvestigationConcurrencyError(current.version);
  if (input.candidateRunId) await assertProjectObject(current.projectId, input.candidateRunId);
  if (input.parentRunId) await assertProjectObject(current.projectId, input.parentRunId);
  if (input.comparisonId) {
    await assertComparisonForProject(current.projectId, input.comparisonId, {
      baselineRunId: current.baselineRunId,
      candidateRunId: input.candidateRunId,
    });
  }
  if (input.replayId) await assertReplay(input.replayId, current.baselineRunId);
  if (input.checkpointId) {
    const canonical = await getCanonicalRun(current.baselineRunId);
    const found = canonical?.checkpoints.some((c) => c.checkpoint_id === input.checkpointId);
    if (!found) throw new InvestigationError("missing_checkpoint", "Checkpoint is not present on the baseline execution.");
  }
  const exp = {
    id: `ex_${randomUUID().slice(0, 10)}`,
    kind: input.kind,
    baselineRunId: current.baselineRunId,
    candidateRunId: input.candidateRunId,
    parentRunId: input.parentRunId,
    checkpointId: input.checkpointId,
    comparisonId: input.comparisonId,
    replayId: input.replayId,
    mutation: input.mutation,
    createdAt: nowIso(),
  };
  const comparisonRefs = input.comparisonId && !current.comparisonRefs.includes(input.comparisonId)
    ? [...current.comparisonRefs, input.comparisonId]
    : current.comparisonRefs;
  const next = {
    ...bump(current, activity(id, "experiment_attached", actor, { experimentId: exp.id })),
    experiments: [...current.experiments, exp],
    comparisonRefs,
  };
  return saveInvestigation(next, expectedVersion);
}

export async function attachEvaluation(
  id: string,
  expectedVersion: number,
  evaluationRunId: string,
  actor?: string,
): Promise<Investigation> {
  const current = await getInvestigation(id);
  if (!current) throw new InvestigationError("not_found", "Investigation not found.", 404);
  await assertEvaluationForProject(current.projectId, evaluationRunId);
  return mutate(id, expectedVersion, actor, (inv) => ({
    ...bump(inv, activity(id, "evaluation_attached", actor, { evaluationRunId })),
    evaluationRefs: inv.evaluationRefs.includes(evaluationRunId)
      ? inv.evaluationRefs
      : [...inv.evaluationRefs, evaluationRunId],
  }));
}

export async function attachRegression(
  id: string,
  expectedVersion: number,
  reportId: string,
  actor?: string,
): Promise<Investigation> {
  const current = await getInvestigation(id);
  if (!current) throw new InvestigationError("not_found", "Investigation not found.", 404);
  await assertRegressionForProject(current.projectId, reportId);
  return mutate(id, expectedVersion, actor, (inv) => ({
    ...bump(inv, activity(id, "regression_attached", actor, { reportId })),
    regressionRefs: inv.regressionRefs.includes(reportId) ? inv.regressionRefs : [...inv.regressionRefs, reportId],
  }));
}

export async function recordResolution(
  id: string,
  expectedVersion: number,
  input: {
    kind: ResolutionKind;
    summary: string;
    hypothesisId?: string;
    experimentId?: string;
    evidenceIds?: string[];
    remainingUncertainty?: string;
  },
  actor?: string,
): Promise<Investigation> {
  const current = await getInvestigation(id);
  if (!current) throw new InvestigationError("not_found", "Investigation not found.", 404);
  if (current.version !== expectedVersion) throw new InvestigationConcurrencyError(current.version);
  const derived = await requireVerifiedImprovement(current, input.kind, input.experimentId);
  let verificationStatus: InvestigationResolution["verificationStatus"] = "unverified";
  if (input.kind === "manual") verificationStatus = "unverified";
  else if (input.kind === "cannot_reproduce" || input.kind === "inconclusive") verificationStatus = "not_applicable";
  else if (input.kind === "verified_improvement") verificationStatus = "verified";
  else if (input.kind === "evidence_supported") verificationStatus = "evidence_supported";
  const resolution: InvestigationResolution = {
    kind: input.kind,
    summary: input.summary,
    hypothesisId: input.hypothesisId,
    experimentId: input.experimentId ?? derived?.experimentId,
    remainingUncertainty: input.remainingUncertainty,
    verificationStatus,
    recordedAt: nowIso(),
    evidenceIds: input.evidenceIds ?? derived?.evidenceRefs.map((r) => r.id) ?? [],
  };
  const next = {
    ...bump(current, activity(id, "resolution_recorded", actor, undefined, {
      kind: resolution.kind,
      verificationStatus,
      verificationId: derived?.id,
    })),
    resolution,
    status: "resolved" as const,
    verificationRecords: derived ? [...current.verificationRecords, derived] : current.verificationRecords,
  };
  return saveInvestigation(next, expectedVersion);
}

export async function resolveEvidence(inv: Investigation): Promise<ResolvedEvidence[]> {
  const out: ResolvedEvidence[] = [];
  for (const ref of inv.evidence) {
    if (ref.kind === "execution" || ref.runId) {
      const runId = ref.runId ?? ref.sourceId;
      const canonical = await getCanonicalRun(runId);
      const run = await getRunStore().getRun(runId);
      if (!canonical && !run) {
        out.push({ ...ref, availability: "missing" });
        continue;
      }
      const currentFingerprint = canonical ? fingerprintCanonical(canonical) : undefined;
      const completeness = canonical?.provenance.metadata?.["execution_completeness"];
      const redacted = Boolean(canonical?.provenance.redaction_verified || canonical?.provenance.metadata?.["redacted"]);
      if (ref.fingerprint && currentFingerprint && !fingerprintsMatch(ref.fingerprint, currentFingerprint, canonical ?? undefined)) {
        out.push({ ...ref, availability: "changed", currentFingerprint });
        continue;
      }
      out.push({
        ...ref,
        availability: redacted ? "redacted" : completeness === "partial" ? "partial" : "available",
        currentFingerprint,
      });
      continue;
    }
    if (ref.kind === "comparison") {
      const comparison = await getRunComparison(ref.sourceId);
      out.push({ ...ref, availability: comparison ? "available" : "missing" });
      continue;
    }
    if (ref.kind === "evaluation_result") {
      const ev = await getEvaluationRun(ref.sourceId);
      out.push({ ...ref, availability: ev ? "available" : "missing" });
      continue;
    }
    if (ref.kind === "regression_report") {
      const report = await getRegressionReport(ref.sourceId);
      out.push({ ...ref, availability: report ? "available" : "missing" });
      continue;
    }
    if (ref.kind === "replay_result" && ref.sourceId) {
      const replay = await getReplayResult(ref.sourceId);
      out.push({ ...ref, availability: replay ? "available" : "missing" });
      continue;
    }
    out.push({ ...ref, availability: "available" });
  }
  return out;
}

export function suggestedTitle(runSummary: string | undefined, runId: string): string {
  const summary = (runSummary ?? "").trim();
  if (summary) return `Investigate: ${summary.slice(0, 80)}`;
  return `Investigate execution ${runId}`;
}

export async function investigationWorkspace(id: string) {
  const investigation = await readInvestigation(id);
  const evidence = await resolveEvidence(investigation);
  const verificationAudit = await auditStoredResolution(investigation);
  const { assessReplayEligibility, assessCheckpoints } = await import("./experimentWorkflow");
  let replayEligibility = null;
  let checkpoints: Awaited<ReturnType<typeof assessCheckpoints>> = [];
  try {
    replayEligibility = await assessReplayEligibility(investigation.baselineRunId);
  } catch {
    replayEligibility = { verdict: "NOT_REPLAYABLE", note: "No canonical baseline artifact." };
  }
  try {
    checkpoints = await assessCheckpoints(investigation.baselineRunId);
  } catch {
    checkpoints = [];
  }
  return { investigation, evidence, verificationAudit, replayEligibility, checkpoints };
}
