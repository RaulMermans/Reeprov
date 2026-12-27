/**
 * GET /api/projects/[projectId]/export
 *   The project as one archive, for `POST /api/project-imports` on another
 *   server. It holds no credential. Runner keys in it are public keys.
 *   ?allow_incomplete=true leaves out records that are damaged or hold text in
 *   the form of a credential, and names them; without it they answer 409.
 *   Auth: x-reeprov-key (owner)
 *   Contract: docs/operations/project-portability.md
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { exportProject } from "@/lib/projects/portability/exportProject";

interface RouteParams {
  params: Promise<{ projectId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { projectId } = await params;
    await authorizeRequest(request, { capability: "DASHBOARD_READ", projectId });
    const allowIncomplete = new URL(request.url).searchParams.get("allow_incomplete") === "true";
    return Response.json(await exportProject(projectId, { allowIncomplete }));
  } catch (error) {
    return apiErrorResponse(error);
  }
}
