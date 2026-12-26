/**
 * GET /api/runs/[runId]/replay-eligibility
 *   Whether a host can replay this run, from which checkpoints, what is
 *   missing, and the plan of expected calls. Reads evidence, runs nothing.
 *   Auth: x-reeprov-key (dashboard read)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { requireRunAccess, seesContent } from "@/lib/auth/runAccess";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getChildren } from "@/lib/core/fork/lineage";
import { verifiedResumesFrom } from "@/lib/core/fork/restorability";
import { assessReplay } from "@/lib/core/replay/eligibility";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);
    const source = await getCanonicalRun(runId);
    if (!source) return NextResponse.json({ message: `Run "${runId}" not found.` }, { status: 404 });
    const eligibility = await assessReplay(source, verifiedResumesFrom(await getChildren(runId)));
    if (seesContent(auth)) return NextResponse.json(eligibility);
    // The plan names every call and can carry checkpoint notes of the agent.
    const { plan: _plan, ...summary } = eligibility;
    return NextResponse.json(summary);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
