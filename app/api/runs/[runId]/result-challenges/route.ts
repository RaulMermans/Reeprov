/**
 * POST /api/runs/[runId]/result-challenges
 *
 * Issues the one-time value that a runner puts into the envelope it signs.
 * It shows that the signature was made for this server, recently, and it can
 * be used for one stored result.
 *
 * Auth: x-reeprov-key (owner, or a project credential with results:write)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { requireRunAccess, runNotFound } from "@/lib/auth/runAccess";
import { issueChallenge } from "@/lib/core/attestation/registry";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { storingRun } from "@/lib/ingest/storeRunEvidence";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "RESULT_SUBMIT" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);
    const issued = await storingRun(runId, async () => {
      const run = await getCanonicalRun(runId);
      if (!run) throw runNotFound(runId);
      return issueChallenge(run.identity.project_id, runId);
    });
    return NextResponse.json(issued, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
