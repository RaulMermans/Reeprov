/**
 * GET /api/runs/[runId]/reliability
 *
 * What is known about one run and how well: completeness, evaluations, replay
 * eligibility, replays, forks and gate verdicts, each with its trust basis.
 * Contains no recorded inputs, outputs, state or free text, so an application
 * can show it with a read-only project credential.
 *
 * Auth: x-reeprov-key (owner, or a project credential with runs:read)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { requireRunAccess, runNotFound } from "@/lib/auth/runAccess";
import { runReliability } from "@/lib/core/trust/runReliability";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);
    const reliability = await runReliability(runId);
    if (!reliability) throw runNotFound(runId);
    return NextResponse.json(reliability);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
