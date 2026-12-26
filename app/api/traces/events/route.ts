/**
 * POST /api/traces/events
 *
 * Appends one or many trace events to a run.
 *
 * Auth: x-reeprov-key (REEPROV_INGEST_KEY or REEPROV_ACCESS_KEY)
 *
 * Body:
 *   events  TraceEvent[]  — array of trace events to ingest
 *
 * Response:
 *   { ok, accepted, duplicates, rejected, results: [{ index, event_id, status, code?, message? }], errors }
 *   200 all succeeded · 207 some rejected · 422 all rejected.
 *
 * Idempotency: an event resent with the same event_id and content is a
 * DUPLICATE and not stored again. The same event_id with other content is
 * REJECTED (EVENT_ID_CONFLICT). The accepted events of one run are stored
 * together and are durable before the answer. When that fails, all of them are
 * REJECTED (PERSISTENCE_FAILED), with status 503 when nothing was accepted.
 *
 * Eval pass-through: when an `eval_completed` event has well-formed metadata,
 * the shared `tryBuildEvalResultFromTraceEvent` helper builds an EvalResult
 * record and appends it to the run.
 */

import { readJsonObject } from "@/lib/api/readJson";
import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { getRunStore, recordIngestDiagnostic, requireIngestAuth, touchIntegrationForProject, type IngestAuthResult } from "@/lib/db/getStores";
import type { RecordDiagnosticInput } from "@/lib/diagnostics/diagnosticTypes";
import { PersistenceError, mustStore, storingRun, writableRun } from "@/lib/ingest/storeRunEvidence";
import { faultPoint } from "@/lib/storage/faultPoint";
import { withoutNulls } from "@/lib/ingest/withoutNulls";
import { traceEventSchema } from "@/lib/proof-layer/schemas";
import type { EvalResult, TraceEvent } from "@/lib/proof-layer/schemas";
import { sanitizeCanonicalRecord } from "@/lib/core/capture/redaction";
import { DEFAULT_CAPTURE_POLICY } from "@/lib/core/capture/policy";
import { tryBuildEvalResultFromTraceEvent } from "@/lib/proof-layer/evalFromTrace";
import { classifyZodIssues } from "@/lib/diagnostics/classifyIngestError";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { applyPolicyToTraceEvent, capturePolicyForRun, refreshCanonicalFromLegacy } from "@/lib/core/capture/runPolicy";
import { ingestHttpStatus } from "@/lib/core/capture/ingestBoundaries";
import { eventFingerprint } from "@/lib/ingest/identity";
import { agentIdFromMetadata, resolveExplicitAgentId } from "@/lib/core/contracts/identity";

interface EventError {
  event_id: string;
  message: string;
}

interface EventResult {
  index: number;
  event_id: string;
  status: "ACCEPTED" | "DUPLICATE" | "REJECTED";
  code?: string;
  message?: string;
  warnings?: string[];
}

/**
 * Accepts events as the published SDKs send them: a failure arrives as
 * `error_message`, which the event contract keeps in metadata.
 */
function fromSdk(raw: unknown): unknown {
  const present = withoutNulls(raw);
  if (typeof present !== "object" || present === null || Array.isArray(present)) return raw;
  const { error_message, ...event } = present as Record<string, unknown>;
  if (typeof error_message !== "string") return event;
  return { ...event, metadata: { error_message, ...(event["metadata"] as object | undefined) } };
}

export async function POST(request: Request) {
  try {
    const auth = await requireIngestAuth(request, "POST /api/traces/events");

    const body = await readJsonObject(request);
    const rawEvents = body["events"];

    if (!Array.isArray(rawEvents)) {
      throw invalidRequest('Body must include an "events" array.');
    }

    if (rawEvents.length === 0) {
      return NextResponse.json({ ok: true, accepted: 0, duplicates: 0, rejected: 0, results: [], errors: [] });
    }

    const results: EventResult[] = [];
    const byRun = new Map<string, Array<{ index: number; parsed: TraceEvent }>>();
    const reject = (index: number, event_id: string, code: string, message: string) =>
      results.push({ index, event_id, status: "REJECTED", code, message });

    for (const [index, raw] of rawEvents.entries()) {
      const parseResult = traceEventSchema.safeParse(fromSdk(raw));
      if (!parseResult.success) {
        const eventId =
          typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>)["event_id"] === "string"
            ? String((raw as Record<string, unknown>)["event_id"])
            : "unknown";
        const message = parseResult.error.issues.map((i) => i.message).join("; ");
        reject(index, eventId, "SCHEMA_VALIDATION_FAILED", message);

        const { category, schemaPath } = classifyZodIssues(parseResult.error.issues);
        const rawRunId =
          typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>)["run_id"] === "string"
            ? String((raw as Record<string, unknown>)["run_id"])
            : undefined;
        const rawEventType =
          typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>)["event_type"] === "string"
            ? String((raw as Record<string, unknown>)["event_type"])
            : undefined;
        await recordIngestDiagnostic({
          runId: rawRunId,
          eventType: rawEventType,
          category,
          errorCode: "400",
          message: `Trace event validation failed: ${message}`,
          schemaPath,
        });
        continue;
      }

      const resolvedAgentId = resolveExplicitAgentId(
        parseResult.data.agent_id,
        agentIdFromMetadata(parseResult.data.metadata)
      );
      parseResult.data = resolvedAgentId
        ? { ...parseResult.data, agent_id: resolvedAgentId }
        : parseResult.data;

      const { run_id } = parseResult.data;
      byRun.set(run_id, [...(byRun.get(run_id) ?? []), { index, parsed: parseResult.data }]);
    }
    faultPoint("events.after_validation");

    for (const [runId, records] of byRun) {
      const outcome = await storeEvents(runId, records, auth);
      results.push(...outcome.results);
      for (const diagnostic of outcome.diagnostics) await recordIngestDiagnostic(diagnostic);
      if (outcome.projectId) await touchIntegrationForProject(outcome.projectId, { runId });
    }
    results.sort((a, b) => a.index - b.index);
    const rejected = results.filter((r) => r.status === "REJECTED");
    const errors: EventError[] = rejected.map((r) => ({ event_id: r.event_id, message: r.message ?? r.code ?? "rejected" }));
    const summary = {
      ok: rejected.length === 0,
      accepted: results.filter((r) => r.status === "ACCEPTED").length,
      duplicates: results.filter((r) => r.status === "DUPLICATE").length,
      rejected: rejected.length,
      results,
      errors,
    };
    const storeFailed = rejected.length === results.length && rejected.some((r) => r.code === "PERSISTENCE_FAILED");
    return NextResponse.json(summary, { status: storeFailed ? 503 : ingestHttpStatus(summary) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

/**
 * Stores the events of one run together with the canonical record that they
 * belong to, so that an acknowledged event is part of the run's evidence even
 * when the agent never reports an end.
 */
async function storeEvents(
  runId: string,
  records: Array<{ index: number; parsed: TraceEvent }>,
  auth: IngestAuthResult,
): Promise<{ results: EventResult[]; diagnostics: RecordDiagnosticInput[]; projectId?: string }> {
  const refuseAll = (code: string, message: string): EventResult[] =>
    records.map(({ index, parsed }) => ({ index, event_id: sanitizeCanonicalRecord(parsed.event_id, DEFAULT_CAPTURE_POLICY), status: "REJECTED", code, message }));
  try {
    return await storingRun(runId, async () => {
      const store = getRunStore();
      const results: EventResult[] = [];
      const diagnostics: RecordDiagnosticInput[] = [];
      const run = await writableRun(runId, auth);
      if (!run) {
        const safeId = sanitizeCanonicalRecord(runId, DEFAULT_CAPTURE_POLICY);
        diagnostics.push(...records.map(({ parsed }) => ({
          integrationId: auth.integration?.integrationId,
          runId: safeId,
          eventType: parsed.event_type,
          category: "run_not_found" as const,
          errorCode: "404",
          message: `Run "${safeId}" not found for incoming trace event.`,
        })));
        return { results: refuseAll("RUN_NOT_FOUND", `Run "${safeId}" not found. Start the run first with POST /api/runs/start.`), diagnostics };
      }

      const canonical = await getCanonicalRun(runId);
      const policy = capturePolicyForRun(canonical);
      const known = new Map(run.traceEvents.map((event) => [event.event_id, event]));
      const knownEvals = new Set(run.evalResults.map((e) => e.eval_id));
      // Written once for the request: a write for each event would make a large batch quadratic.
      const added: { events: TraceEvent[]; evalResults: EvalResult[] } = { events: [], evalResults: [] };
      for (const { index, parsed } of records) {
        const warnings: string[] = [];
        // Build eval evidence from the verdict-bearing metadata before content
        // minimization, then store the event under the run's content mode.
        const evalResult = tryBuildEvalResultFromTraceEvent(sanitizeCanonicalRecord(parsed, policy));
        const event = applyPolicyToTraceEvent(parsed, policy);
        const prior = known.get(event.event_id);
        if (prior && eventFingerprint(prior) !== eventFingerprint(event)) {
          results.push({
            index, event_id: event.event_id, status: "REJECTED", code: "EVENT_ID_CONFLICT",
            message: "This event_id already holds different content; the first record is kept.",
          });
          continue;
        }
        if (!prior) {
          added.events.push(event);
          known.set(event.event_id, event);
        }
        // Also for a duplicate, which repairs an eval that an earlier release lost.
        if (evalResult) {
          const appended = !knownEvals.has(evalResult.eval_id);
          if (appended) added.evalResults.push(evalResult);
          knownEvals.add(evalResult.eval_id);
          if (!prior && !appended) {
            warnings.push(`EVAL_ID_ALREADY_RECORDED: "${evalResult.eval_id}" already has a result in this run; the first result is kept.`);
          }
        } else if (event.event_type === "eval_completed") {
          warnings.push("EVAL_NOT_RECORDED: eval_completed requires eval_id, eval_name and a boolean passed verdict; no EvalResult was stored.");
          diagnostics.push({
            projectId: run.runRecord.project_id,
            runId,
            eventType: event.event_type,
            category: "malformed_metadata",
            errorCode: "422",
            message: "eval_completed event requires eval_id, eval_name, and a boolean passed verdict; it was not converted to an EvalResult.",
          });
        }
        results.push({ index, event_id: event.event_id, status: prior ? "DUPLICATE" : "ACCEPTED", warnings: warnings.length > 0 ? warnings : undefined });
      }

      if (added.events.length + added.evalResults.length > 0) {
        mustStore(await store.appendEvidence(runId, added));
        const saved = (await store.getRun(runId))!;
        await saveCanonicalRun(refreshCanonicalFromLegacy(canonical, saved));
      }
      return { results, diagnostics, projectId: run.runRecord.project_id };
    });
  } catch (error) {
    // The run's events were stored together, so none of them was.
    if (error instanceof PersistenceError) return { results: refuseAll("PERSISTENCE_FAILED", error.message), diagnostics: [] };
    if (error instanceof ApiError) return { results: refuseAll(error.error.toUpperCase(), error.message), diagnostics: [] };
    throw error;
  }
}
