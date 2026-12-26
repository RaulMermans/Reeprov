/** Which stored runs a caller of the project-scoped endpoints may see. */

import { ApiError } from "@/lib/api/errors";
import { getRunStore } from "@/lib/db/getStores";
import { mayAccess, type AuthorizeResult } from "./accessControl";

export const runNotFound = (runId: string): ApiError => new ApiError(404, "run_not_found", `Run "${runId}" not found.`, true);

/**
 * Refuses a project credential for a run of another project exactly like a run
 * that does not exist. Call it before anything that could answer differently.
 */
export async function requireRunAccess(auth: AuthorizeResult, runId: string): Promise<void> {
  if (!auth.credential) return;
  const run = await getRunStore().getRun(runId).catch(() => null);
  if (!run || !mayAccess(auth, run.runRecord.project_id)) throw runNotFound(runId);
}

/** Whether recorded inputs, outputs and free text may be part of the answer. */
export const seesContent = (auth: AuthorizeResult): boolean => !auth.credential || auth.credential.scopes.includes("content:read");
