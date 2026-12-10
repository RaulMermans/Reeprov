import { getRunStore, touchIntegrationForProject } from "@/lib/db/getStores";
import { mutateCanonicalRun, getCanonicalRun } from "@/lib/core/capture/persistence";
import { applyPolicyToTraceEvent, capturePolicyForRun, refreshCanonicalFromLegacy } from "@/lib/core/capture/runPolicy";
import { withRunWriteLock } from "@/lib/runs/runStore";
import { runRecordSchema, traceEventSchema } from "@/lib/proof-layer/schemas";
import type { TraceEvent } from "@/lib/proof-layer/schemas";
import { eventFingerprint } from "./identity";
import type { NormalizationResult } from "./types";

export interface PersistIngestOutcome {
  runId: string;
  accepted: number;
  duplicates: number;
  conflicts: Array<{ event_id: string; reason: string }>;
  rejected: number;
  completeness: "partial" | "complete";
}

export async function persistNormalizedResult(
  result: NormalizationResult,
  projectId: string,
  projectName: string,
): Promise<PersistIngestOutcome> {
  const conflicts: Array<{ event_id: string; reason: string }> = [];
  let accepted = 0;
  let duplicates = 0;
  let rejected = 0;

  await withRunWriteLock(result.runId, async () => {
    const store = getRunStore();
    let existing = await store.getRun(result.runId);
    if (!existing) {
      const started_at = result.events[0]?.timestamp ?? new Date().toISOString();
      const runRecord = runRecordSchema.parse({
        run_id: result.runId,
        workflow_id: result.workflowId,
        project_id: projectId,
        project_name: projectName,
        status: result.completeness === "complete" ? "completed" : "running",
        started_at,
        completed_at: result.completeness === "complete" ? (result.events.at(-1)?.timestamp ?? started_at) : undefined,
        model_calls_count: 0,
        tool_calls_count: 0,
        evals_passed: 0,
        evals_failed: 0,
        artifact_refs: [],
        summary: result.summary,
      });
      const created = await store.createRun(runRecord);
      if (!created.saved) throw new Error(created.warning ?? "persistence_unavailable");
      existing = await store.getRun(result.runId);
    } else if (existing.runRecord.project_id !== projectId) {
      throw Object.assign(new Error("run_id_conflict"), { code: "run_id_conflict" });
    }

    const policy = capturePolicyForRun(await getCanonicalRun(result.runId));
    for (const raw of result.events) {
      const parsed = traceEventSchema.safeParse({ ...raw, run_id: result.runId });
      if (!parsed.success) {
        rejected += 1;
        continue;
      }
      const prior = existing?.traceEvents.find((e) => e.event_id === parsed.data.event_id);
      if (prior) {
        if (eventFingerprint(prior) !== eventFingerprint(parsed.data)) {
          conflicts.push({ event_id: parsed.data.event_id, reason: "conflicting_duplicate" });
        } else {
          duplicates += 1;
        }
        continue;
      }
      const event: TraceEvent = applyPolicyToTraceEvent(parsed.data, policy);
      const appended = await store.appendTraceEvent(result.runId, event);
      if (appended.warning) {
        rejected += 1;
        continue;
      }
      if (appended.appended) accepted += 1;
      else duplicates += 1;
      existing = await store.getRun(result.runId);
    }

    const saved = await store.getRun(result.runId);
    if (saved) {
      await mutateCanonicalRun(result.runId, (current) => {
        const artifact = refreshCanonicalFromLegacy(current, saved);
        const priorMeta = (artifact.provenance.metadata ?? {}) as Record<string, unknown>;
        const priorConflicts = Array.isArray(priorMeta["conflicts"]) ? priorMeta["conflicts"] : [];
        artifact.provenance = {
          capture_method: result.imported ? "imported_fixture" : "http_api",
          adapter_version: result.adapterVersion,
          captured_by: result.adapterId,
          redaction_verified: true,
          metadata: {
            ...priorMeta,
            ...result.provenance,
            source_trace_id: result.source.traceId,
            unsupported_fields: result.unsupportedFields,
            normalization_warnings: result.warnings,
            conflicts: [...priorConflicts, ...conflicts],
            execution_completeness: result.completeness,
            imported: result.imported,
            replay_from_telemetry: false,
          },
        };
        if (result.completeness === "partial") {
          artifact.execution = { ...artifact.execution, status: "running" };
        }
        return { artifact, value: undefined };
      });
    }
  });

  void touchIntegrationForProject(projectId, { runId: result.runId });
  return {
    runId: result.runId,
    accepted,
    duplicates,
    conflicts,
    rejected,
    completeness: result.completeness,
  };
}
