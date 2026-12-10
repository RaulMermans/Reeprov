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
  readInvestigation,
  recordResolution,
  removeEvidence,
  resolveEvidence,
  updateHypothesis,
  updateMetadata,
} from "@/lib/core/investigation/service";
import type { EvidenceKind, ExperimentKind, InvestigationStatus, ResolutionKind } from "@/lib/core/contracts/investigation";

export async function GET(
  request: Request,
  context: { params: Promise<{ investigationId: string }> },
) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    const { investigationId } = await context.params;
    const investigation = await readInvestigation(investigationId);
    const evidence = await resolveEvidence(investigation);
    return NextResponse.json({ investigation, evidence });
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
    const body = await request.json() as {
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
      verificationStatus?: "unverified" | "evidence_supported" | "verified" | "not_applicable";
      resolutionKind?: ResolutionKind;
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
        verificationStatus: body.verificationStatus,
        hypothesisId: body.hypothesisId,
      }, actor);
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
  return NextResponse.json({ error: (error as Error).message }, { status: 500 });
}
