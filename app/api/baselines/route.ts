import { NextRequest, NextResponse } from "next/server";
import {
  listRegressionBaselines,
  getRegressionBaseline,
} from "@/lib/core/regression/persistence";
import { BaselineManager } from "@/lib/core/regression/baseline";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { ApiError, apiErrorResponse } from "@/lib/api/errors";
import { getCanonicalRun } from "@/lib/core/capture/persistence";

/** A baseline approves a stored run of its own project; anything else cannot gate later. */
async function requireProjectRun(runId: string, projectId: string): Promise<void> {
  const run = await getCanonicalRun(runId);
  if (!run) throw new ApiError(404, "run_not_found", `Run '${runId}' not found.`, true);
  if (run.identity.project_id !== projectId) {
    throw new ApiError(409, "project_mismatch", `Run '${runId}' does not belong to project '${projectId}'.`, true);
  }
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

    await authorizeRequest(request, {
      capability: "DASHBOARD_READ",
      projectId: projectId ?? undefined,
    });

    if (baselineId) {
      const baseline = await getRegressionBaseline(baselineId);
      if (!baseline) {
        return NextResponse.json({ error: `Baseline '${baselineId}' not found.` }, { status: 404 });
      }
      return NextResponse.json({ baseline });
    }

    let baselines = await listRegressionBaselines();
    if (agentId) {
      baselines = baselines.filter((b) => b.agent_id === agentId);
    }
    if (projectId) {
      baselines = baselines.filter((b) => b.project_id === projectId);
    }

    return NextResponse.json({ baselines });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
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
      if (!body.previous_baseline_id || !body.candidate_run_id) {
        return NextResponse.json(
          { error: "previous_baseline_id and candidate_run_id required for supersede" },
          { status: 400 }
        );
      }
      const current = await requireBaseline(body.previous_baseline_id, body.project_id);
      if (current.status !== "ACTIVE") {
        throw new ApiError(409, "baseline_not_active", `Baseline '${current.baseline_id}' is ${current.status}.`, true);
      }
      await requireProjectRun(body.candidate_run_id, current.project_id);
      const { previous, next } = await BaselineManager.supersedeBaseline(
        body.previous_baseline_id,
        {
          projectId: current.project_id,
          agentId: body.agent_id,
          runId: body.candidate_run_id,
          configurationHash: body.candidate_config_hash ?? "cand_hash",
          evalSuiteId: body.eval_suite_id,
          evalSuiteVersion: body.eval_suite_version ?? 1,
          datasetId: body.dataset_id,
          datasetVersion: body.dataset_version,
          approvedBy: body.approved_by,
          label: body.label,
          releaseVersion: body.release_version,
        },
        body.reason
      );
      return NextResponse.json({ previous, baseline: next }, { status: 201 });
    }

    // Default: create baseline
    if (body.run_id) await requireProjectRun(body.run_id, body.project_id ?? "default_project");
    const baseline = await BaselineManager.createBaseline({
      projectId: body.project_id ?? "default_project",
      agentId: body.agent_id,
      runId: body.run_id,
      configurationHash: body.configuration_hash ?? "initial_hash",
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
