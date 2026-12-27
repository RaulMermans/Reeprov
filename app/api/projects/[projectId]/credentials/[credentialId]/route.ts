/**
 * DELETE /api/projects/[projectId]/credentials/[credentialId]: revokes a
 * credential. It is refused from the next request on, on every server.
 *
 * Auth: x-reeprov-key (owner)
 */

import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { revokeCredential } from "@/lib/auth/projectCredentials";
import { inExistingProject } from "@/lib/projects/existingProject";

interface RouteParams {
  params: Promise<{ projectId: string; credentialId: string }>;
}

export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const { projectId, credentialId } = await params;
    const credential = await inExistingProject(projectId, (id) => revokeCredential(id, credentialId));
    if (!credential) throw new ApiError(404, "credential_not_found", "Credential not found.", true);
    return NextResponse.json({ credential });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
