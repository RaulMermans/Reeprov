/** GET /api/evals/runs/[runId]   One evaluation. Auth: owner, or a credential of its project. */

import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest, mayAccess } from "@/lib/auth/accessControl";
import { evaluationView } from "@/lib/auth/evaluationAccess";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getEvaluationRun } from "@/lib/core/evals/persistence";

export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });
    const { runId } = await context.params;
    const evaluation = await getEvaluationRun(runId);
    const projectId = auth.credential && evaluation
      && (evaluation.project_id ?? (await getCanonicalRun(evaluation.target_run_ids[0] ?? "").catch(() => null))?.identity.project_id);
    if (!evaluation || !mayAccess(auth, projectId)) throw new ApiError(404, "evaluation_not_found", `Evaluation run '${runId}' not found.`, true);
    return NextResponse.json({ evaluation_run: evaluationView(auth, evaluation) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
