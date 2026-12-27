/**
 * Canonical Run & Execution Boundary Persistence Layer.
 *
 * Implements dual-mode persistence (File + Postgres) for canonical RunArtifacts,
 * ExecutionBoundaries, ContextSnapshots, and content blobs.
 *
 * Backward Compatibility Guarantee:
 * Legacy runs that lack canonical records are seamlessly adapted via adaptLegacyRunToRunArtifact.
 */

import { join } from "node:path";
import { runArtifactSchema, type RunArtifact } from "../contracts/runArtifact";
import { adaptLegacyRunToRunArtifact } from "../adapters/legacyRunAdapter";
import { canonicalToLegacyEvalResult } from "../adapters/evalCompatibility";
import { getDb, hasDatabaseUrl } from "../../db/client";
import { ensureSchema } from "../../db/migrate";
import { getRunStore } from "../../db/getStores";
import { globalCaptureMetrics } from "./metrics";
import { sanitizeCanonicalRecord } from "./redaction";
import { DEFAULT_CAPTURE_POLICY } from "./policy";
import { getContentStore, storeNamedContent } from "./contentStore";
import { splitPayloads } from "./payloads";
import { canonicalJsonStringify } from "./hashing";
import { traceEventTypeSchema, type TraceEvent } from "../../proof-layer/schemas";
import type { SavedRun } from "../../runs/runTypes";
import type { z } from "zod";

type TraceEventType = z.infer<typeof traceEventTypeSchema>;

import { ApiError } from "@/lib/api/errors";
import { faultPoint } from "@/lib/storage/faultPoint";
import { EvidenceCorruptError, readOwnedJson, writeOwnedJson } from "@/lib/storage/fileKey";
import { isSealed, openRecord, sealRecord } from "@/lib/storage/sealedRecord";
import { settleStore, storeRoot, withRunTransaction } from "@/lib/storage/storeTransaction";
import { readSavedRun, writeSavedRun } from "../../runs/runStore";
import { insertProjectedRecords, insertRunRow, restoreRunRow, wholeMs } from "../../runs/pgRunStore";

export const canonicalDir = () => join(storeRoot(), "runs");
export const canonicalRunId = (artifact: { identity?: { run_id?: string } }) => artifact?.identity?.run_id;

// ── Legacy Run Projection ───────────────────────────────────────────────────

function projectToSavedRun(artifact: RunArtifact, existingSaved?: SavedRun | null): SavedRun {
  const now = new Date().toISOString();
  const existingEventsMap = new Map((existingSaved?.traceEvents ?? []).map((e) => [e.event_id, e]));

  const projectedEvents = artifact.trajectory.map((step) => {
    const existing = existingEventsMap.get(step.step_id);
    if (existing) {
      return existing;
    }
    const origType = (step.metadata?.["original_event_type"] as string) || (step.metadata?.["event_type"] as string);
    let event_type: TraceEventType = "node_completed";
    if (origType && (traceEventTypeSchema.options as readonly string[]).includes(origType)) {
      event_type = origType as TraceEventType;
    } else if (step.name.endsWith("run_started") || step.step_id.endsWith("run_started")) {
      event_type = "run_started";
    } else if (step.name.endsWith("run_completed") || step.step_id.endsWith("run_completed")) {
      event_type = "run_completed";
    } else if (step.name.endsWith("run_failed") || step.step_id.endsWith("run_failed")) {
      event_type = "run_failed";
    }
    if (step.step_type === "handoff") {
      event_type = "agent_handoff";
    }
    return {
      event_id: step.step_id,
      run_id: artifact.identity.run_id,
      workflow_id: artifact.identity.workflow_id,
      event_type,
      timestamp: step.started_at,
      duration_ms: step.duration_ms,
      node_id: step.node_id,
      agent_id: step.agent_id,
      parent_event_id: step.parent_step_id,
      status: step.status === "failed" ? "failed" : "completed",
      input_summary: step.input_summary,
      output_summary: step.output_summary,
      metadata: step.metadata,
    } satisfies TraceEvent;
  });

  // Include any existing events that weren't in trajectory
  for (const existing of (existingSaved?.traceEvents ?? [])) {
    if (!projectedEvents.some((e) => e.event_id === existing.event_id)) {
      projectedEvents.push(existing);
    }
  }

  return {
    runRecord: {
      run_id: artifact.identity.run_id,
      workflow_id: artifact.identity.workflow_id,
      project_id: artifact.identity.project_id,
      project_name: artifact.identity.project_name ?? artifact.identity.project_id,
      status: artifact.execution.status === "cancelled" || artifact.execution.status === "timed_out"
        ? "failed"
        : artifact.execution.status,
      summary: artifact.execution.summary,
      started_at: artifact.execution.started_at,
      completed_at: artifact.execution.completed_at,
      total_cost_usd: artifact.observability.total_cost_usd,
      total_duration_ms: artifact.observability.total_duration_ms,
      model_calls_count: artifact.observability.model_calls_count,
      tool_calls_count: artifact.observability.tool_calls_count,
      evals_passed: artifact.observability.evals_passed,
      evals_failed: artifact.observability.evals_failed,
      approval_status: artifact.safety?.approval_status === "not_required" ? undefined : artifact.safety?.approval_status,
      artifact_refs: (artifact.artifacts ?? []).map((a) => a.uri ?? ""),
    },
    traceEvents: projectedEvents,
    toolCalls: (artifact.tools ?? []).map((tc) => ({
      tool_call_id: tc.tool_call_id,
      run_id: artifact.identity.run_id,
      node_id: tc.node_id ?? "unknown",
      tool_name: tc.tool_name,
      permission_class: tc.permission_class,
      input_summary: tc.input_summary,
      output_summary: tc.output_summary,
      status: tc.status === "failed" ? "failed" : tc.status === "completed" ? "completed" : "pending",
      error: tc.error,
      started_at: tc.started_at,
      completed_at: tc.completed_at,
      duration_ms: tc.duration_ms,
    })),
    evalResults: (artifact.evals ?? []).map(canonicalToLegacyEvalResult),
    artifactRefs: (artifact.artifacts ?? []).map((a) => a.uri ?? ""),
    createdAt: artifact.identity.created_at,
    updatedAt: now,
  };
}

// ── Public Persistence API ──────────────────────────────────────────────────

/** Persists a canonical RunArtifact, or joins the surrounding store transaction. */
export async function saveCanonicalRun(artifact: RunArtifact): Promise<{ success: boolean; runId: string }> {
  return withRunTransaction(artifact.identity.run_id, () => persistCanonicalRun(artifact));
}

/** Runs inside a store transaction: everything here is stored, or nothing. */
/**
 * Stores an imported run as it was, times included. False when the id is taken.
 * Call it in the import's transaction. In PostgreSQL it takes no lock of its
 * own: the key constraint decides, and one lock per run is more than the
 * server has for a large project.
 */
export async function restoreRun(saved: SavedRun, canonical: RunArtifact | null): Promise<boolean> {
  const runId = saved.runRecord.run_id;
  if (hasDatabaseUrl()) {
    const sql = getDb();
    if (!(await insertRunRow(sql, saved))) return false;
    await insertProjectedRecords(sql, saved);
    if (canonical) {
      await persistCanonicalRun(canonical);
      await restoreRunRow(sql, saved);
    }
    return true;
  }
  return withRunTransaction(runId, async () => {
    if ((await readSavedRun(runId)) || (await readStoredArtifact(runId))) return false;
    if (canonical) await persistCanonicalRun(canonical);
    await writeSavedRun(saved);
    return true;
  });
}

async function persistCanonicalRun(received: RunArtifact): Promise<{ success: boolean; runId: string }> {
  const startMs = Date.now();
  const runId = received.identity.run_id;

  try {
    // Validate before either storage backend writes a byte. Existing unsafe
    // artifacts remain untouched and must be remediated explicitly.
    if (canonicalJsonStringify(sanitizeCanonicalRecord(received, DEFAULT_CAPTURE_POLICY)) !==
        canonicalJsonStringify(received)) {
      throw new ApiError(422, "privacy_validation_failed", "PRIVACY_VALIDATION_FAILED: canonical run contains unsanitized sensitive content; remediate the artifact before persistence.", false);
    }
    const { artifact, blobs } = splitPayloads(received);
    for (const blob of blobs) await getContentStore().put(blob.content, blob.mimeType);
    const stored = sealRecord(artifact);
    const serialized = JSON.stringify(stored, null, 2);
    await storeNamedContent(serialized);
    faultPoint("tx.after_payload");
    if (hasDatabaseUrl()) {
      const sql = getDb();
      const now = new Date().toISOString();

      const artifactRefs: string[] = artifact.artifacts
        .map((a) => a.uri ?? "")
        .filter((u) => u.length > 0);

      // Upsert ap_runs
      await sql`
        INSERT INTO ap_runs (
          run_id, project_id, workflow_id, project_name, status, summary,
          started_at, completed_at, total_cost_usd, total_duration_ms,
          model_calls_count, tool_calls_count, evals_passed, evals_failed,
          approval_status, artifact_refs, error_summary,
          parent_run_id, root_run_id, fork_checkpoint_id, experiment_id,
          updated_at
        ) VALUES (
          ${runId},
          ${artifact.identity.project_id},
          ${artifact.identity.workflow_id},
          ${artifact.identity.project_name ?? artifact.identity.project_id},
          ${artifact.execution.status},
          ${artifact.execution.summary},
          ${artifact.execution.started_at},
          ${artifact.execution.completed_at ?? null},
          ${artifact.observability.total_cost_usd ?? null},
          ${wholeMs(artifact.observability.total_duration_ms)},
          ${artifact.observability.model_calls_count},
          ${artifact.observability.tool_calls_count},
          ${artifact.observability.evals_passed},
          ${artifact.observability.evals_failed},
          ${artifact.safety.approval_status === "not_required" ? null : artifact.safety.approval_status},
          ${artifactRefs},
          ${artifact.execution.error?.message ?? null},
          ${artifact.lineage?.parent_run_id ?? null},
          ${artifact.lineage?.root_run_id ?? null},
          ${artifact.lineage?.fork_checkpoint_id ?? null},
          ${artifact.lineage?.experiment_id ?? null},
          ${now}
        )
        ON CONFLICT (run_id) DO UPDATE SET
          status = EXCLUDED.status,
          summary = EXCLUDED.summary,
          completed_at = EXCLUDED.completed_at,
          total_cost_usd = EXCLUDED.total_cost_usd,
          total_duration_ms = EXCLUDED.total_duration_ms,
          model_calls_count = EXCLUDED.model_calls_count,
          tool_calls_count = EXCLUDED.tool_calls_count,
          evals_passed = EXCLUDED.evals_passed,
          evals_failed = EXCLUDED.evals_failed,
          approval_status = EXCLUDED.approval_status,
          artifact_refs = EXCLUDED.artifact_refs,
          error_summary = EXCLUDED.error_summary,
          parent_run_id = EXCLUDED.parent_run_id,
          root_run_id = EXCLUDED.root_run_id,
          fork_checkpoint_id = EXCLUDED.fork_checkpoint_id,
          experiment_id = EXCLUDED.experiment_id,
          updated_at = EXCLUDED.updated_at
      `;

      // Upsert ap_canonical_runs
      await sql`
        INSERT INTO ap_canonical_runs (
          run_id, schema_version, artifact_data, updated_at
        ) VALUES (
          ${runId},
          ${artifact.schema_version},
          ${serialized},
          ${now}
        )
        ON CONFLICT (run_id) DO UPDATE SET
          schema_version = EXCLUDED.schema_version,
          artifact_data = EXCLUDED.artifact_data,
          updated_at = EXCLUDED.updated_at
      `;

      // Same projection the file store gets, so getRun answers alike on both.
      await insertProjectedRecords(sql, projectToSavedRun(artifact));
    } else {
      await writeOwnedJson<unknown>(canonicalDir(), runId, ".canonical.json", (a) => canonicalRunId(a as RunArtifact), stored);
      await writeSavedRun(projectToSavedRun(artifact, await readSavedRun(runId)));
    }
    faultPoint("tx.after_run_record");

    const latencyMs = Date.now() - startMs;
    globalCaptureMetrics.recordPersistenceLatency(latencyMs);

    return { success: true, runId };
  } catch (err) {
    globalCaptureMetrics.recordFailure();
    throw err;
  }
}

/**
 * Retrieves a canonical RunArtifact by runId.
 * Falls back to adapting legacy runs if no canonical record exists.
 */
export async function getCanonicalRun(runId: string): Promise<RunArtifact | null> {
  const stored = await readStoredArtifact(runId);
  if (stored) return openArtifact(stored, runId);
  // Fallback: adapt a run that predates canonical records.
  const legacy = await getRunStore().getRun(runId);
  return legacy ? adaptLegacyRunToRunArtifact(legacy) : null;
}

/** The stored canonical record as it is, damaged or not. Null when the run has none. */
export async function readStoredArtifact(runId: string): Promise<unknown> {
  if (hasDatabaseUrl()) {
    // The database is authoritative. A local copy is never used in its place:
    // it can be stale, or belong to a run that was deleted through another node.
    await ensureSchema();
    const [row] = await getDb()`SELECT artifact_data FROM ap_canonical_runs WHERE run_id = ${runId}`;
    return row ? row["artifact_data"] : null;
  }
  await settleStore();
  return readOwnedJson<RunArtifact>(canonicalDir(), runId, ".canonical.json", canonicalRunId);
}

/** A stored artifact, or EvidenceCorruptError. A damaged one never falls back to a poorer record. */
export function openArtifact(stored: unknown, runId: string): RunArtifact {
  const what = `The recorded evidence of run ${runId}`;
  const record = openRecord(stored, what);
  const parsed = runArtifactSchema.safeParse(record);
  if (parsed.success) return parsed.data;
  // With a matching checksum it is what was stored, so its structure is no sign of damage.
  if (isSealed(stored)) return record as unknown as RunArtifact;
  throw new EvidenceCorruptError(what, "it does not have the expected structure");
}

export interface CanonicalMutation<T> {
  /** The artifact to persist; omit to leave storage unchanged. */
  artifact?: RunArtifact;
  value: T;
}

/**
 * Authoritative read-modify-write for one canonical run.
 *
 * The mutator sees the latest persisted artifact (or the legacy adaptation)
 * while this run is locked, on this server and on any other that uses the same
 * store. Concurrent ingestion therefore cannot lose updates.
 */
export async function mutateCanonicalRun<T>(
  runId: string,
  mutator: (current: RunArtifact | null) => Promise<CanonicalMutation<T>> | CanonicalMutation<T>,
): Promise<T> {
  return withRunTransaction(runId, async () => {
    const result = await mutator(await getCanonicalRun(runId));
    if (result.artifact) await persistCanonicalRun(result.artifact);
    return result.value;
  });
}
