/**
 * How an ingest endpoint stores evidence of one run: every record of the
 * request in one store transaction, acknowledged only after it is durable.
 */

import { ApiError, isUnstorableText, unstorableText } from "@/lib/api/errors";
import { AccessControlError } from "@/lib/auth/accessControl";
import { getIntegrationStore, getRunStore, type IngestAuthResult } from "@/lib/db/getStores";
import { ResultRefused } from "@/lib/core/attestation/refused";
import type { SavedRun } from "@/lib/runs/runTypes";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";

/** The store could not be reached or written. Nothing was acknowledged; every ingest call can be repeated. */
export class PersistenceError extends ApiError {
  constructor(cause: unknown) {
    super(503, "persistence_unavailable", "The evidence could not be stored. Check the server's storage, then send the request again.", true);
    this.cause = cause;
  }
}

/** Runs `fn` in one store transaction. An answer the caller can act on passes through; anything else is a 503. */
export async function storing<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
  try {
    return await withStoreTransaction(keys, fn);
  } catch (error) {
    if (error instanceof ApiError || error instanceof AccessControlError || error instanceof ResultRefused) throw error;
    if (isUnstorableText(error)) throw unstorableText(); // Sending it again cannot help.
    console.error("[ingest] The store refused a write:", error);
    throw new PersistenceError(error);
  }
}

export const storingRun = <T>(runId: string, fn: () => Promise<T>): Promise<T> => storing([`run:${runId}`], fn);

/** Store methods answer with a warning. Inside a transaction that must undo the whole change. */
export function mustStore<T extends { warning?: string }>(result: T): T {
  if (result.warning) throw new Error(result.warning);
  return result;
}

/** The run, when it exists and this key may write to it. Otherwise null: a key must not learn which runs others have. */
export async function writableRun(runId: string, auth: IngestAuthResult): Promise<SavedRun | null> {
  const run = await getRunStore().getRun(runId);
  return run && (!auth.integration || run.runRecord.project_id === auth.integration.projectId) ? run : null;
}

/**
 * Refuses a project key that was revoked, or whose project was deleted, after
 * the request was authenticated. Without this a run could appear in a project
 * that no longer exists. Call it while holding `project:<id>`.
 */
export async function requireLiveKey(auth: IngestAuthResult): Promise<void> {
  if (!auth.integration) return;
  const current = await getIntegrationStore().getIntegration(auth.integration.integrationId);
  if (!current?.ingestKeyHash || current.ingestKeyHash !== auth.integration.ingestKeyHash) {
    throw new ApiError(401, "unauthorized", "This ingest key is no longer valid.", true);
  }
}
