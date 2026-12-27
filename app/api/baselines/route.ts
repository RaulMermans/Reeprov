import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import {
  listRegressionBaselines,
  getRegressionBaseline,
} from "@/lib/core/regression/persistence";
import { BaselineManager } from "@/lib/core/regression/baseline";
import { authorizeRequest, mayAccess } from "@/lib/auth/accessControl";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJson } from "@/lib/api/readJson";
import { getCanonicalRun } from "@/lib/core/capture/persistence";

const caseRunsInput = z.array(z.object({ case_id: z.string().min(1), run_id: z.string().min(1) })).min(1).optional();

/** One run per dataset case, if the baseline covers a dataset. */
function caseRunsOf(body: Record<string, unknown>) {
  const parsed = caseRunsInput.safeParse(body["case_runs"]);
  if (!parsed.success) throw invalidRequest("case_runs must be a list of { case_id, run_id }.");
  return parsed.data;
}

async function requireBaseline(id: string, projectId?: string) {
  const baseline = await getRegressionBaseline(id);
  if (!baseline) throw new ApiError(404, "baseline_not_found", `Baseline '${id}' not found.`, true);
  if (projectId && baseline.project_id !== projectId) {
    throw new ApiError(409, "project_mismatch", `Baseline '${id}' does not belong to project '${projectId}'.`, true);
  }
  return baseline;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const baselineId = searchParams.get("id");
    const agentId = searchParams.get("agent_id");
    const projectId = searchParams.get("project_id");

    const auth = await authorizeRequest(request, {
      capability: "PROJECT_READ",
      projectId: projectId ?? undefined,
    });

    if (baselineId) {
      const baseline = await getRegressionBaseline(baselineId);
      if (!baseline || !mayAccess(auth, baseline.project_id)) {
        return NextResponse.json({ error: `Baseline '${baselineId}' not found.` }, { status: 404 });
      }
      return NextResponse.json({ baseline });
    }

    let baselines = (await listRegressionBaselines(projectId ?? undefined)).filter((b) => mayAccess(auth, b.project_id));
    if (agentId) {
      baselines = baselines.filter((b) => b.agent_id === agentId);
    }
    return NextResponse.json({ baselines });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await readJson(request);
    await authorizeRequest(request, {
      capability: "DASHBOARD_WRITE",
      projectId: body.project_id ?? undefined,
    });
    const action = body.action || "create";

    if (action === "revoke") {
      if (!body.baseline_id) {
        return NextResponse.json({ error: "baseline_id required for revoke" }, { status: 400 });
      }
      await requireBaseline(body.baseline_id, body.project_id);
      const updated = await BaselineManager.revokeBaseline(
        body.baseline_id,
        body.revoked_by ?? "api_user",
        body.reason ?? "Revoked via API"
      );
      return NextResponse.json({ baseline: updated });
    }

    if (action === "supersede") {
      const caseRuns = caseRunsOf(body);
      if (!body.previous_baseline_id || !(body.candidate_run_id || caseRuns)) {
        return NextResponse.json(
          { error: "previous_baseline_id and candidate_run_id (or case_runs) required for supersede" },
          { status: 400 }
        );
      }
      const current = await requireBaseline(body.previous_baseline_id, body.project_id);
      if (current.status !== "ACTIVE") {
        throw new ApiError(409, "baseline_not_active", `Baseline '${current.baseline_id}' is ${current.status}.`, true);
      }
      const { previous, next } = await BaselineManager.supersedeBaseline(
        body.previous_baseline_id,
        {
          projectId: current.project_id,
          agentId: body.agent_id,
          runId: body.candidate_run_id,
          caseRuns,
          // The same suite and dataset as before, unless the request names others.
          evalSuiteId: body.eval_suite_id ?? current.eval_suite_id,
          evalSuiteVersion: body.eval_suite_version ?? (body.eval_suite_id ? 1 : current.eval_suite_version),
          datasetId: body.dataset_id ?? current.dataset_id,
          datasetVersion: body.dataset_version ?? (body.dataset_id ? undefined : current.dataset_version),
          approvedBy: body.approved_by,
          label: body.label,
          releaseVersion: body.release_version,
        },
        body.reason
      );
      return NextResponse.json({ previous, baseline: next }, { status: 201 });
    }

    // Default: create baseline
    if (!body.eval_suite_id) throw invalidRequest("eval_suite_id is required.");
    const caseRuns = caseRunsOf(body);
    const firstRun = body.run_id ?? caseRuns?.[0]?.run_id;
    const projectId = body.project_id ?? (firstRun && (await getCanonicalRun(firstRun))?.identity.project_id) ?? "default_project";
    const baseline = await BaselineManager.approve({
      projectId,
      caseRuns,
      agentId: body.agent_id,
      runId: body.run_id,
      configurationHash: body.configuration_hash,
      evalSuiteId: body.eval_suite_id,
      evalSuiteVersion: body.eval_suite_version ?? 1,
      datasetId: body.dataset_id,
      datasetVersion: body.dataset_version,
      approvedBy: body.approved_by,
      label: body.label,
      releaseVersion: body.release_version,
    });

    return NextResponse.json({ baseline }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
