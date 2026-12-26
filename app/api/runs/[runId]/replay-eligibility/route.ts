/**
 * GET /api/runs/[runId]/replay-eligibility
 *   Whether a host can replay this run, from which checkpoints, what is
 *   missing, and the plan of expected calls. Reads evidence, runs nothing.
 *   Auth: x-reeprov-key (dashboard read)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getChildren } from "@/lib/core/fork/lineage";
import { verifiedResumesFrom } from "@/lib/core/fork/restorability";
import { assessReplay } from "@/lib/core/replay/eligibility";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    const { runId } = await params;
    const source = await getCanonicalRun(runId);
    if (!source) return NextResponse.json({ message: `Run "${runId}" not found.` }, { status: 404 });
    return NextResponse.json(await assessReplay(source, verifiedResumesFrom(await getChildren(runId))));
  } catch (error) {
    return apiErrorResponse(error);
  }
}
