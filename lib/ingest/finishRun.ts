/** What POST /api/runs/complete and /api/runs/fail have in common: ending a run once, as one change. */

import { NextResponse } from "next/server";
import { invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { mutateCanonicalRun } from "@/lib/core/capture/persistence";
import { DEFAULT_CAPTURE_POLICY } from "@/lib/core/capture/policy";
import { sanitizeCanonicalRecord } from "@/lib/core/capture/redaction";
import { finalizeCanonicalArtifact } from "@/lib/core/capture/runPolicy";
import { getRunStore, recordIngestDiagnostic, touchIntegrationForProject, type IngestAuthResult } from "@/lib/db/getStores";
import { assertTraceContract, summarizeRun } from "@/lib/proof-layer/index";
import { traceEventSchema, type RunRecord, type TraceEvent } from "@/lib/proof-layer/schemas";
import { mustStore, storingRun, writableRun } from "./storeRunEvidence";

const FINISHED = new Set<RunRecord["status"]>(["completed", "failed", "degraded"]);

const ALREADY_FINISHED =
  "RUN_ALREADY_FINISHED: this run ended earlier with another outcome. The first one is kept; nothing was changed.";

export async function finishRun(request: Request, auth: IngestAuthResult, outcome: "completed" | "failed"): Promise<Response> {
  const route = outcome === "failed" ? "POST /api/runs/fail" : "POST /api/runs/complete";
  const rawBody = await readJsonObject(request);
  const body = sanitizeCanonicalRecord(rawBody, DEFAULT_CAPTURE_POLICY);

  const run_id = body["run_id"];
  if (!run_id || typeof run_id !== "string") throw invalidRequest("run_id is required.");
  const text = (key: string) => (typeof body[key] === "string" ? body[key] as string : undefined);
  const number = (key: string) => (typeof body[key] === "number" ? body[key] as number : undefined);
  const error_summary = text("error_summary");
  if (outcome === "failed" && !error_summary) throw invalidRequest("error_summary is required.");

  const warnings: string[] = [];
  if (Array.isArray(body["checkpoints"]) || Array.isArray(body["state"])) {
    warnings.push(`RAW_CHECKPOINTS_IGNORED: checkpoints/state sent at ${outcome} time are not trusted; register restorable checkpoints while the run executes.`);
  }

  const finished = await storingRun(run_id, async () => {
    const store = getRunStore();
    const saved = await writableRun(run_id, auth);
    if (!saved) return null;

    // A client that lost the answer sends the same end again.
    if (FINISHED.has(saved.runRecord.status) && saved.runRecord.completed_at) {
      const failedBefore = saved.traceEvents.some((e) => e.event_id === `${run_id}::run_failed`);
      const summary = outcome === "failed" ? error_summary : text("summary");
      const differs = failedBefore !== (outcome === "failed") || (summary !== undefined && summary !== saved.runRecord.summary);
      return { saved, repeated: true, differs };
    }

    const at = new Date().toISOString();
    const base = { run_id, workflow_id: saved.runRecord.workflow_id, timestamp: at };
    const cost = number("total_cost_usd");
    const duration = number("total_duration_ms");
    const totals = { ...(cost === undefined ? {} : { cost_usd: cost }), ...(duration === undefined ? {} : { duration_ms: duration }) };
    const summary = error_summary ?? text("summary");
    const events: TraceEvent[] = outcome === "failed"
      ? [
          { ...base, event_id: `${run_id}::error`, event_type: "error", status: "failed", output_summary: error_summary, metadata: { error_summary } },
          { ...base, event_id: `${run_id}::run_failed`, event_type: "run_failed", status: "failed", output_summary: error_summary, ...totals },
        ]
      : [{
          ...base, event_id: `${run_id}::run_completed`, event_type: "run_completed", status: "completed", ...totals,
          ...(text("summary") === undefined ? {} : { output_summary: text("summary") }),
        }];
    for (const event of events) mustStore(await store.appendTraceEvent(run_id, traceEventSchema.parse(event)));

    const { traceEvents, evalResults } = (await store.getRun(run_id))!;
    const derived = summarizeRun(traceEvents, evalResults);
    const status = outcome === "failed" ? "failed"
      : derived.status === "failed" || derived.status === "degraded" ? derived.status : "completed";
    const patch: Partial<RunRecord> = {
      completed_at: at,
      status,
      model_calls_count: derived.modelCallsCount,
      tool_calls_count: derived.toolCallsCount,
      evals_passed: derived.evalsPassedCount,
      evals_failed: derived.evalsFailedCount,
      ...(summary === undefined ? {} : { summary }),
      ...(cost === undefined ? {} : { total_cost_usd: cost }),
      ...(duration === undefined ? {} : { total_duration_ms: duration }),
      ...(outcome === "completed" && Array.isArray(body["artifact_refs"]) ? { artifact_refs: body["artifact_refs"] as string[] } : {}),
    };
    if (!(outcome === "failed" ? await store.failRun(run_id, patch) : await store.completeRun(run_id, patch))) {
      throw new Error(`The end of run ${run_id} could not be stored.`);
    }
    const final = (await store.getRun(run_id))!;
    // Preserves boundaries, registered checkpoints, observations and capture policy.
    await mutateCanonicalRun(run_id, (current) => ({
      artifact: finalizeCanonicalArtifact(current, final, {
        status, completedAt: at, durationMs: duration, costUsd: cost, output: rawBody["output"], errorMessage: outcome === "failed" ? error_summary : undefined,
      }),
      value: undefined,
    }));
    return { saved: final, repeated: false, differs: false };
  });

  if (!finished) {
    await recordIngestDiagnostic({
      integrationId: auth.integration?.integrationId,
      runId: run_id,
      category: "run_not_found",
      errorCode: "404",
      message: `Run "${run_id}" not found on ${route}.`,
    });
    return NextResponse.json({ message: `Run "${run_id}" not found.` }, { status: 404 });
  }

  const { saved, repeated, differs } = finished;
  if (differs) warnings.push(ALREADY_FINISHED);
  if (!repeated) await touchIntegrationForProject(saved.runRecord.project_id, { runId: run_id, runStatus: saved.runRecord.status });
  return NextResponse.json({
    runRecord: saved.runRecord,
    contractResult: assertTraceContract(saved.traceEvents),
    ...(outcome === "completed" ? { runSummary: summarizeRun(saved.traceEvents, saved.evalResults) } : {}),
    ...(repeated ? { idempotent_replay: true } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  });
}
