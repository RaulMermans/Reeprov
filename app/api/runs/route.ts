/**
 * GET /api/runs
 *
 * Lists saved run summaries. Supports optional query params:
 *   ?projectId=campaign-sandbox    — filter by project
 *   ?workflowId=campaign-rec-v1   — filter by workflow
 *   ?status=failed                 — filter by status
 *   ?limit=50                      — max results (default 50, max 200)
 *
 * Auth: x-reeprov-key (owner, or a project credential with runs:read, which
 *   lists its own project only and without free text)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest, AccessControlError, mayAccess } from "@/lib/auth/accessControl";
import { seesContent } from "@/lib/auth/runAccess";
import { getRunStore } from "@/lib/db/getStores";

export async function GET(request: Request) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });

    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId") ?? auth.projectId;
    if (projectId && !mayAccess(auth, projectId)) throw new AccessControlError(404, "not_found", "Not found.");
    const workflowId = url.searchParams.get("workflowId") ?? undefined;
    const status = url.searchParams.get("status") ?? undefined;
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Math.max(1, Math.min(200, parseInt(limitParam, 10))) : 50;

    const runs = await getRunStore().listRuns({ projectId, workflowId, status, limit });

    // The summary is free text of the agent.
    const visible = seesContent(auth) ? runs : runs.map(({ summary: _summary, ...run }) => run);
    return NextResponse.json({ runs: visible, count: visible.length });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
