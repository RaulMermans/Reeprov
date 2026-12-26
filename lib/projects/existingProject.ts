/** Work on a project that must not be deleted meanwhile. */

import { ApiError } from "@/lib/api/errors";
import { getIntegrationStore } from "@/lib/db/getStores";
import { storing } from "@/lib/ingest/storeRunEvidence";

/** Takes the project id only: other identifiers of the same project would give a second lock. */
export function inExistingProject<T>(projectId: string, fn: (projectId: string) => Promise<T>): Promise<T> {
  return storing([`project:${projectId}`], async () => {
    if (!(await getIntegrationStore().getIntegrationByProjectId(projectId))) {
      throw new ApiError(404, "project_not_found", `Project '${projectId}' not found.`, true);
    }
    return fn(projectId);
  });
}
