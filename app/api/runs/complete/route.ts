/**
 * POST /api/runs/complete
 *
 * Marks a run as completed. Optionally accepts final summary, artifact refs,
 * total cost, and total duration. Emits a run_completed trace event and runs
 * trace contract validation.
 *
 * Auth: x-reeprov-key (REEPROV_INGEST_KEY or REEPROV_ACCESS_KEY)
 *
 * Body:
 *   run_id            string    — required
 *   summary?          string
 *   total_cost_usd?   number
 *   total_duration_ms? number
 *   artifact_refs?    string[]
 *
 * The whole change is one store transaction. Sending the same end again is
 * safe: the first outcome is kept and returned with idempotent_replay.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { requireIngestAuth } from "@/lib/db/getStores";
import { finishRun } from "@/lib/ingest/finishRun";

export async function POST(request: Request) {
  try {
    const auth = await requireIngestAuth(request, "POST /api/runs/complete");
    return await finishRun(request, auth, "completed");
  } catch (error) {
    return apiErrorResponse(error);
  }
}
