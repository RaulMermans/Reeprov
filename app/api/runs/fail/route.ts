/**
 * POST /api/runs/fail
 *
 * Marks a run as failed. Requires an error_summary message.
 * Emits run_failed and error trace events.
 *
 * Auth: x-reeprov-key (REEPROV_INGEST_KEY or REEPROV_ACCESS_KEY)
 *
 * Body:
 *   run_id             string   — required
 *   error_summary      string   — required human-readable error description
 *   total_cost_usd?    number
 *   total_duration_ms? number
 *
 * The whole change is one store transaction. Sending the same end again is
 * safe: the first outcome is kept and returned with idempotent_replay.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { requireIngestAuth } from "@/lib/db/getStores";
import { finishRun } from "@/lib/ingest/finishRun";

export async function POST(request: Request) {
  try {
    const auth = await requireIngestAuth(request, "POST /api/runs/fail");
    return await finishRun(request, auth, "failed");
  } catch (error) {
    return apiErrorResponse(error);
  }
}
