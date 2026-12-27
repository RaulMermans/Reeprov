/**
 * POST /api/traces/boundaries
 *
 * Ingests replay-grade execution boundaries for one or more runs.
 *
 * Auth: x-reeprov-key (REEPROV_INGEST_KEY or REEPROV_ACCESS_KEY)
 *
 * Body:
 *   boundaries: records of the boundary contract (lib/core/capture/boundaryContract.ts,
 *   docs/architecture/boundary-model.md)
 *
 * Response: per-record accounting (see lib/core/capture/ingestBoundaries.ts).
 *   200 all records succeeded · 207 some rejected · 422 all rejected.
 * Clients must check `rejected` / `results`, never the HTTP status alone.
 */

import { readJsonObject } from "@/lib/api/readJson";
import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { requireIngestAuth } from "@/lib/db/getStores";
import { PersistenceError, storingRun, writableRun } from "@/lib/ingest/storeRunEvidence";
import { BoundaryContractError, parseBoundaryRecord } from "@/lib/core/capture/boundaryContract";
import type { RawBoundaryInput } from "@/lib/core/capture/types";
import {
  ingestBoundariesForRun,
  ingestHttpStatus,
  summarizeIngest,
  type BoundaryIngestResult,
} from "@/lib/core/capture/ingestBoundaries";

export async function POST(request: Request) {
  try {
    const auth = await requireIngestAuth(request, "POST /api/traces/boundaries");
    const body = await readJsonObject(request);
    const rawBoundaries = body["boundaries"];

    if (!Array.isArray(rawBoundaries)) {
      throw invalidRequest('Body must include a "boundaries" array.');
    }

    const results: BoundaryIngestResult[] = [];
    const byRun = new Map<string, Array<{ index: number; raw: RawBoundaryInput }>>();
    rawBoundaries.forEach((item, index) => {
      try {
        const raw = parseBoundaryRecord(item);
        if (!raw.runId) throw new BoundaryContractError("MISSING_RUN_ID", 'Missing required "runId" on boundary.');
        byRun.set(raw.runId, [...(byRun.get(raw.runId) ?? []), { index, raw }]);
      } catch (error) {
        if (!(error instanceof BoundaryContractError)) throw error;
        const { run_id, runId = run_id, boundary_id, boundaryId = boundary_id } = (item ?? {}) as Record<string, unknown>;
        results.push({
          index, status: "REJECTED", code: error.code, message: error.detail,
          run_id: typeof runId === "string" ? runId : undefined,
          boundary_id: typeof boundaryId === "string" ? boundaryId : undefined,
        });
      }
    });

    for (const [runId, records] of byRun) {
      const refuseAll = (code: string, message: string) => results.push(...records.map(({ index, raw }) =>
        ({ index, run_id: runId, boundary_id: raw.boundaryId, status: "REJECTED" as const, code, message })));
      try {
        const stored = await storingRun(runId, async () =>
          (await writableRun(runId, auth)) ? ingestBoundariesForRun(runId, records) : null);
        if (stored) results.push(...stored);
        else refuseAll("RUN_NOT_FOUND", `Run "${runId}" not found or not owned by integration scope.`);
      } catch (error) {
        // The run's records were stored together, so none of them was.
        if (error instanceof PersistenceError) refuseAll("PERSISTENCE_FAILED", error.message);
        else if (error instanceof ApiError) refuseAll(error.error.toUpperCase(), error.message);
        else throw error;
      }
    }

    const summary = summarizeIngest(results);
    const storeFailed = summary.rejected === summary.results.length && summary.results.some((r) => r.code === "PERSISTENCE_FAILED");
    return NextResponse.json(summary, { status: storeFailed ? 503 : ingestHttpStatus(summary) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
