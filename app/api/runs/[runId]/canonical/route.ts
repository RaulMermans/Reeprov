/**
 * GET /api/runs/[runId]/canonical
 * Returns the canonical RunArtifact for a run (or an adapted legacy run if created prior to v1).
 *
 * Payloads above the inline limit are named by content_ref. With
 * ?content=inline their content is included, for a reader without this store.
 *
 * Auth: x-reeprov-key (REEPROV_ACCESS_KEY or REEPROV_INGEST_KEY)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest, AccessControlError } from "@/lib/auth/accessControl";
import { requireRunAccess } from "@/lib/auth/runAccess";
import { inlinePayloads } from "@/lib/core/capture/payloads";
import { getCanonicalRun } from "@/lib/core/capture/persistence";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_CONTENT" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);

    const canonical = await getCanonicalRun(runId);
    if (!canonical) {
      return NextResponse.json(
        { message: `Run "${runId}" not found.` },
        { status: 404 }
      );
    }

    const inline = new URL(request.url).searchParams.get("content") === "inline";
    return NextResponse.json(inline ? await inlinePayloads(canonical) : canonical);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
