import { ApiError } from "@/lib/api/errors";
import { getRunStore, touchIntegrationForProject, type IngestAuthResult } from "@/lib/db/getStores";
import { mutateCanonicalRun, getCanonicalRun } from "@/lib/core/capture/persistence";
import { applyPolicyToTraceEvent, capturePolicyForRun, refreshCanonicalFromLegacy } from "@/lib/core/capture/runPolicy";
import { runRecordSchema, traceEventSchema } from "@/lib/proof-layer/schemas";
import { inStoreTransaction } from "@/lib/storage/storeTransaction";
import type { TraceEvent } from "@/lib/proof-layer/schemas";
import { eventFingerprint } from "./identity";
import { mustStore, requireLiveKey, storing } from "./storeRunEvidence";
import type { NormalizationResult } from "./types";

export interface PersistIngestOutcome {
  runId: string;
  accepted: number;
  duplicates: number;
  conflicts: Array<{ event_id: string; reason: string }>;
  rejected: number;
  completeness: "partial" | "complete";
}

const TERMINAL_RUN = new Set(["completed", "failed", "cancelled", "timed_out", "degraded"]);

function flattenTraces(result: NormalizationResult): NormalizationResult[] {
  return [result, ...(result.relatedTraces ?? [])];
}

export async function persistNormalizedBatch(
  results: NormalizationResult[],
  projectId: string,
  projectName: string,
  auth?: IngestAuthResult,
): Promise<PersistIngestOutcome[]> {
  const outcomes: PersistIngestOutcome[] = [];
  for (const result of results) {
    outcomes.push(await persistNormalizedResult(
      { ...result, relatedTraces: undefined },
      projectId,
      projectName,
      auth,
    ));
  }
  return outcomes;
}

export async function persistNormalizedResult(
  result: NormalizationResult,
  projectId: string,
  projectName: string,
  auth?: IngestAuthResult,
): Promise<PersistIngestOutcome> {
  const related = result.relatedTraces ?? [];
  if (related.length > 0) {
    const [primary, ...rest] = flattenTraces(result);
    const outcomes = await persistNormalizedBatch([primary!, ...rest], projectId, projectName, auth);
    const merged: PersistIngestOutcome = {
      runId: primary!.runId,
      accepted: 0,
      duplicates: 0,
      conflicts: [],
      rejected: 0,
      completeness: primary!.completeness,
    };
    for (const o of outcomes) {
      merged.accepted += o.accepted;
      merged.duplicates += o.duplicates;
      merged.conflicts.push(...o.conflicts);
      merged.rejected += o.rejected;
    }
    return merged;
  }

  const conflicts: Array<{ event_id: string; reason: string }> = [];
  let accepted = 0;
  let duplicates = 0;
  let rejected = 0;
  const ingestReceivedAt = new Date().toISOString();

  await storing([`project:${projectId}`, `run:${result.runId}`], async () => {
    if (auth) await requireLiveKey(auth);
    const store = getRunStore();
    let existing = await store.getRun(result.runId);
    if (!existing) {
      const firstObserved = result.events.find((e) => e.timestamp && e.metadata?.["timestamp_provenance"] === "source");
      const started_at = firstObserved?.timestamp || ingestReceivedAt;
      const runRecord = runRecordSchema.parse({
        run_id: result.runId,
        workflow_id: result.workflowId,
        project_id: projectId,
        project_name: projectName,
        // Ended below, once its events are stored.
        status: "running",
        started_at,
        model_calls_count: 0,
        tool_calls_count: 0,
        evals_passed: 0,
        evals_failed: 0,
        artifact_refs: [],
        summary: result.summary,
      });
      mustStore(await store.createRun(runRecord));
      existing = await store.getRun(result.runId);
    } else if (existing.runRecord.project_id !== projectId) {
      throw new ApiError(409, "run_id_conflict", `run_id "${result.runId}" already exists for a different project.`, true);
    }

    const policy = capturePolicyForRun(await getCanonicalRun(result.runId));
    const known = new Map((existing?.traceEvents ?? []).map((e) => [e.event_id, e]));
    const added: TraceEvent[] = [];
    for (const raw of result.events) {
      const parsed = traceEventSchema.safeParse({ ...raw, run_id: result.runId });
      if (!parsed.success) {
        rejected += 1;
        continue;
      }
      const event: TraceEvent = applyPolicyToTraceEvent(parsed.data, policy);
      const prior = known.get(event.event_id);
      if (!prior) {
        known.set(event.event_id, event);
        added.push(event);
        accepted += 1;
      } else if (eventFingerprint(prior) !== eventFingerprint(event)) {
        conflicts.push({ event_id: event.event_id, reason: "conflicting_duplicate" });
      } else {
        duplicates += 1;
      }
    }
    if (added.length > 0) mustStore(await store.appendEvidence(result.runId, { events: added }));

    let saved = await store.getRun(result.runId);
    if (saved) {
      const priorStatus = saved.runRecord.status;
      const alreadyTerminal = TERMINAL_RUN.has(priorStatus);
      if (result.completeness === "complete" && !alreadyTerminal) {
        await store.completeRun(result.runId, {
          status: result.failed ? "failed" : "completed",
          completed_at: saved.traceEvents.filter((e) => e.timestamp).at(-1)?.timestamp || ingestReceivedAt,
          summary: result.summary,
        });
        saved = (await store.getRun(result.runId)) ?? saved;
      }

      const latest = saved;
      await mutateCanonicalRun(result.runId, (current) => {
        const refreshed = refreshCanonicalFromLegacy(current, latest);
        // Telemetry is observation. It never creates an execution boundary.
        refreshed.boundaries = current?.provenance.capture_method === "legacy_adaptation" ? [] : current?.boundaries ?? [];
        const priorMeta = (refreshed.provenance.metadata ?? {}) as Record<string, unknown>;
        const priorConflicts = Array.isArray(priorMeta["conflicts"]) ? priorMeta["conflicts"] : [];
        const priorCompleteness = priorMeta["execution_completeness"];
        const completionLocked = priorCompleteness === "complete" || alreadyTerminal;
        const nextCompleteness = completionLocked ? "complete" : result.completeness;
        const completionWarnings = [...result.warnings];
        if (completionLocked && result.completeness === "partial") {
          completionWarnings.push("late_arriving_spans_on_completed_run");
        }
        if (completionLocked && result.completeness === "complete" && priorCompleteness === "complete") {
          completionWarnings.push("repeated_completion_hint");
        }
        refreshed.provenance = {
          capture_method: result.imported ? "imported_fixture" : "http_api",
          adapter_version: result.adapterVersion,
          captured_by: result.adapterId,
          redaction_verified: true,
          metadata: {
            ...priorMeta,
            ...result.provenance,
            source_trace_id: result.source.traceId,
            unsupported_fields: result.unsupportedFields,
            normalization_warnings: completionWarnings,
            conflicts: [...priorConflicts, ...conflicts],
            execution_completeness: nextCompleteness,
            completion_state: nextCompleteness === "complete"
              ? (result.completeness === "complete" || priorCompleteness === "complete" ? "explicit_complete" : "complete")
              : "partial_observation",
            ingest_received_at: ingestReceivedAt,
            imported: result.imported,
            replay_from_telemetry: false,
          },
        };
        if (nextCompleteness === "complete") {
          refreshed.execution = {
            ...refreshed.execution,
            status: refreshed.execution.status === "failed" || refreshed.execution.status === "degraded"
              ? refreshed.execution.status
              : "completed",
          };
        } else if (!completionLocked) {
          refreshed.execution = { ...refreshed.execution, status: "running" };
        }
        return { artifact: refreshed, value: undefined };
      });
    }
  });

  // A caller with a transaction of its own does this after it: the run is not stored yet.
  if (!inStoreTransaction()) await touchIntegrationForProject(projectId, { runId: result.runId });
  return {
    runId: result.runId,
    accepted,
    duplicates,
    conflicts,
    rejected,
    completeness: result.completeness,
  };
}
