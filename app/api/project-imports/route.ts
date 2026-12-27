/**
 * POST /api/project-imports
 *   Body: an archive from GET /api/projects/[projectId]/export, unchanged.
 *   All of it is stored in one transaction, or nothing.
 *   201 IMPORTED, 200 ALREADY_IMPORTED for the same archive again, 200 VALID
 *   with ?dry_run=true. 409 when the project or an id exists here, 413 when it
 *   is too large, 422 when it is damaged, incomplete or of another version.
 *   Auth: x-reeprov-key (owner)
 *   Contract: docs/operations/project-portability.md
 */

import { ApiError, apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { maxArchiveBytes } from "@/lib/projects/portability/format";
import { importProject } from "@/lib/projects/portability/importProject";

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const dryRun = new URL(request.url).searchParams.get("dry_run") === "true";
    const result = await importProject(await readLimited(request, maxArchiveBytes()), { dryRun });
    return Response.json(result, { status: result.status === "IMPORTED" ? 201 : 200 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

/** Stops reading at the limit, whatever length the sender declared. */
async function readLimited(request: Request, limit: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) throw new ApiError(413, "archive_too_large", `The archive is larger than this server accepts (${limit / 1024 / 1024} MB, REEPROV_MAX_ARCHIVE_MB).`, true);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
