import { parseField, readFields } from "@/lib/api/readJson";
import { experimentMutationSchema } from "@/lib/core/contracts/lineage";
import { apiErrorResponse } from "@/lib/api/errors";
import { NextResponse } from "next/server";
import { AccessControlError, authorizeRequest } from "@/lib/auth/accessControl";
import { InvestigationConcurrencyError } from "@/lib/core/investigation/persistence";
import {
  addHypothesis,
  attachEvaluation,
  attachEvidence,
  attachExperiment,
  attachRegression,
  changeStatus,
  InvestigationError,
  investigationWorkspace,
  recordResolution,
  removeEvidence,
  updateHypothesis,
  updateMetadata,
} from "@/lib/core/investigation/service";
import {
  associateCandidate,
  cancelExperiment,
  compareExperiment,
  createExperiment,
  evaluateExperiment,
  runOfflineReplay,
  verifyExperiment,
} from "@/lib/core/investigation/experimentWorkflow";
import type { ExperimentMode } from "@/lib/core/contracts/investigationExperiment";
import type { EvidenceKind, ExperimentKind, InvestigationStatus, ResolutionKind } from "@/lib/core/contracts/investigation";

export async function GET(
  request: Request,
  context: { params: Promise<{ investigationId: string }> },
) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    const { investigationId } = await context.params;
    return NextResponse.json(await investigationWorkspace(investigationId));
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ investigationId: string }> },
) {
  try {
    const auth = await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const { investigationId } = await context.params;
    const body = (await readFields(request, {
      string: [
        "action", "title", "description", "severity", "status", "statement",
        "failureCategory", "hypothesisId", "reason", "hypothesisStatus", "kind", "sourceId",
        "runId", "boundaryId", "annotation", "evidenceId", "candidateRunId", "parentRunId",
        "checkpointId", "comparisonId", "replayId", "mutation", "evaluationRunId", "reportId",
        "summary", "remainingUncertainty", "resolutionKind", "mode", "experimentId", "runtimeAdapterId",
        "evaluationSuiteId", "correlationNonce",
      ],
      number: ["expectedVersion", "evaluationSuiteVersion"],
    })) as {
      expectedVersion?: number;
      action?: string;
      title?: string;
      description?: string;
      severity?: "low" | "medium" | "high" | "critical";
      status?: InvestigationStatus;
      statement?: string;
      failureCategory?: string;
      hypothesisId?: string;
      reason?: string;
      hypothesisStatus?: "proposed" | "supported" | "rejected" | "inconclusive";
      kind?: string;
      sourceId?: string;
      runId?: string;
      boundaryId?: string;
      annotation?: string;
      evidenceId?: string;
      candidateRunId?: string;
      parentRunId?: string;
      checkpointId?: string;
      comparisonId?: string;
      replayId?: string;
      mutation?: string;
      evaluationRunId?: string;
      reportId?: string;
      summary?: string;
      remainingUncertainty?: string;
      resolutionKind?: ResolutionKind;
      mode?: ExperimentMode;
      experimentId?: string;
      mutations?: unknown[];
      runtimeAdapterId?: string;
      evaluationSuiteId?: string;
      evaluationSuiteVersion?: number;
      correlationNonce?: string;
    };
    if (typeof body.expectedVersion !== "number") {
      return NextResponse.json({ error: "expectedVersion is required." }, { status: 400 });
    }
    const actor = auth.projectId ?? "operator";
    const v = body.expectedVersion;
    const action = body.action ?? "update_metadata";
    let investigation;
    if (action === "update_metadata") {
      investigation = await updateMetadata(investigationId, v, {
        title: body.title,
        description: body.description,
        severity: body.severity,
      }, actor);
    } else if (action === "set_status" || action === "archive") {
      investigation = await changeStatus(
        investigationId,
        v,
        action === "archive" ? "archived" : body.status!,
        actor,
      );
    } else if (action === "add_hypothesis") {
      investigation = await addHypothesis(investigationId, v, {
        statement: body.statement ?? "",
        failureCategory: body.failureCategory as never,
      }, actor);
    } else if (action === "update_hypothesis") {
      investigation = await updateHypothesis(investigationId, v, body.hypothesisId ?? "", {
        status: body.hypothesisStatus,
        reason: body.reason,
      }, actor);
    } else if (action === "attach_evidence") {
      investigation = await attachEvidence(investigationId, v, {
        kind: (body.kind ?? "execution") as EvidenceKind,
        sourceId: body.sourceId ?? "",
        runId: body.runId,
        boundaryId: body.boundaryId,
        annotation: body.annotation,
      }, actor);
    } else if (action === "remove_evidence") {
      investigation = await removeEvidence(investigationId, v, body.evidenceId ?? "", actor);
    } else if (action === "attach_experiment") {
      investigation = await attachExperiment(investigationId, v, {
        kind: (body.kind ?? "linked_alternative") as ExperimentKind,
        candidateRunId: body.candidateRunId,
        parentRunId: body.parentRunId,
        checkpointId: body.checkpointId,
        comparisonId: body.comparisonId,
        replayId: body.replayId,
        mutation: body.mutation,
      }, actor);
    } else if (action === "attach_evaluation") {
      investigation = await attachEvaluation(investigationId, v, body.evaluationRunId ?? "", actor);
    } else if (action === "attach_regression") {
      investigation = await attachRegression(investigationId, v, body.reportId ?? "", actor);
    } else if (action === "resolve") {
      investigation = await recordResolution(investigationId, v, {
        kind: body.resolutionKind ?? "manual",
        summary: body.summary ?? "",
        remainingUncertainty: body.remainingUncertainty,
        hypothesisId: body.hypothesisId,
        experimentId: body.experimentId,
      }, actor);
    } else if (action === "create_experiment") {
      const created = await createExperiment(investigationId, v, {
        mode: body.mode ?? "independently_captured_candidate",
        hypothesisId: body.hypothesisId,
        checkpointId: body.checkpointId,
        mutations: body.mutations === undefined ? undefined : parseField("mutations", experimentMutationSchema.array(), body.mutations) as never,
        runtimeAdapterId: body.runtimeAdapterId,
        evaluationSuiteId: body.evaluationSuiteId,
        evaluationSuiteVersion: body.evaluationSuiteVersion,
        actor,
      });
      return NextResponse.json({
        investigation: created.investigation,
        experiment: created.experiment,
        manifest: created.manifest,
      });
    } else if (action === "associate_candidate") {
      investigation = await associateCandidate(investigationId, v, body.experimentId ?? "", body.candidateRunId ?? "", {
        replayId: body.replayId,
        correlationNonce: body.correlationNonce,
      });
    } else if (action === "offline_replay") {
      investigation = await runOfflineReplay(investigationId, v, body.experimentId ?? "");
    } else if (action === "compare_experiment") {
      investigation = await compareExperiment(investigationId, v, body.experimentId ?? "");
    } else if (action === "evaluate_experiment") {
      investigation = await evaluateExperiment(investigationId, v, body.experimentId ?? "", body.evaluationSuiteId, body.evaluationSuiteVersion);
    } else if (action === "verify_experiment") {
      const verified = await verifyExperiment(investigationId, v, body.experimentId ?? "");
      return NextResponse.json({ investigation: verified.investigation, verification: verified.verification });
    } else if (action === "cancel_experiment") {
      investigation = await cancelExperiment(investigationId, v, body.experimentId ?? "");
    } else {
      return NextResponse.json({ error: `Unknown action ${action}` }, { status: 400 });
    }
    return NextResponse.json({ investigation });
  } catch (error) {
    return jsonError(error);
  }
}

function jsonError(error: unknown) {
  if (error instanceof AccessControlError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof InvestigationError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof InvestigationConcurrencyError) {
    return NextResponse.json({ error: error.message, code: "version_conflict", currentVersion: error.currentVersion }, { status: 409 });
  }
  return apiErrorResponse(error);
}
