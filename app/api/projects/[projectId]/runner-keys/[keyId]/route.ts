/**
 * DELETE /api/projects/[projectId]/runner-keys/[keyId]?reason=retired|compromised
 *
 * Revokes a signing key. No new result signed with it is stored. Results that
 * are stored keep their signature and show that the key was revoked, when, and
 * why.
 *
 * Auth: x-reeprov-key (owner)
 */

import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { revocationReasonSchema, revokeRunnerKey } from "@/lib/core/attestation/registry";
import { inExistingProject } from "@/lib/projects/existingProject";

interface RouteParams {
  params: Promise<{ projectId: string; keyId: string }>;
}

export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const { projectId, keyId } = await params;
    const reason = revocationReasonSchema.safeParse((new URL(request.url).searchParams.get("reason") ?? "retired").toUpperCase());
    if (!reason.success) throw invalidRequest("reason must be retired, rotated or compromised.");
    const runner_key = await inExistingProject(projectId, (id) => revokeRunnerKey(id, keyId, reason.data));
    if (!runner_key) throw new ApiError(404, "runner_key_not_found", "Runner key not found.", true);
    return NextResponse.json({ runner_key });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
