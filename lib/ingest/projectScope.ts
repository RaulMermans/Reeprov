import { ApiError } from "@/lib/api/errors";
import type { requireIngestAuth } from "@/lib/db/getStores";

type IngestAuth = Awaited<ReturnType<typeof requireIngestAuth>>;

/** The project that telemetry belongs to: the key's own, or the named one for an unscoped key. */
export function ingestProject(request: Request, auth: IngestAuth): string {
  const scoped = auth.integration?.projectId ?? auth.projectId;
  const named = request.headers.get("x-reeprov-project-id")?.trim();
  if (scoped && named && scoped !== named) {
    throw new ApiError(403, "forbidden_scope", "This ingest key is not authorized for the given project.", true);
  }
  const projectId = scoped ?? named;
  if (!projectId) {
    throw new ApiError(400, "missing_project", "Provide a project-scoped ingest key or x-reeprov-project-id.", true);
  }
  return projectId;
}
