/**
 * File-backed run store.
 *
 * Layout:
 *   .reeprov/runs/
 *     index.json         — array of RunSummary, newest first
 *     {runId}.json       — full SavedRun
 *
 * This implementation is swappable: callers depend only on RunStore.
 * Fails gracefully if the filesystem is read-only (e.g. Vercel production).
 *
 * Safety:
 * - Run IDs map to file names through fileKey (no path traversal, no collisions).
 * - Duplicate trace event IDs (event_id) are deduplicated on append.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TraceEvent, ToolCallRecord, EvalResult, RunRecord } from "@/lib/proof-layer/schemas";
import type { AppendResult, RunStore, RunSummary, SavedRun, SaveRunResult } from "./runTypes";
import { buildRunSummary } from "./runSummary";
import { deleteStoredRun } from "./deleteRun";

import { EvidenceCorruptError, readOwnedJson, removeOwnedJson, writeOwnedJson } from "@/lib/storage/fileKey";
import { indexFile, settleStore, storeRoot, withRunTransaction } from "@/lib/storage/storeTransaction";

// ── Store directory ───────────────────────────────────────────────────────────

const storeDir = () => join(storeRoot(), "runs");

/**
 * Serializes every read-modify-write of one record and stores its changes as
 * one unit. The saved run and the canonical artifact share the run's key.
 */
export const withRunWriteLock = withRunTransaction;

/** Like withRunWriteLock, but a failure becomes the method's failure result. */
async function lockedOr<T>(runId: string, onError: (warning: string) => T, fn: () => Promise<T>): Promise<T> {
  try {
    return await withRunWriteLock(runId, fn);
  } catch (err) {
    return onError(err instanceof Error ? err.message : "Unknown persistence error");
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const savedRunId = (saved: SavedRun) => saved?.runRecord?.run_id;

/** Lists stored runs from their own files, so a lost index never hides evidence. */
async function rebuildIndex(): Promise<RunSummary[]> {
  const names = await readdir(storeDir()).catch(() => [] as string[]);
  const summaries = new Map<string, RunSummary>();
  for (const name of names) {
    if (!name.endsWith(".json") || name.endsWith(".canonical.json") || name === "index.json") continue;
    try {
      const summary = buildRunSummary(JSON.parse(await readFile(join(storeDir(), name), "utf8")) as SavedRun);
      const known = summaries.get(summary.run_id);
      if (!known || known.updatedAt < summary.updatedAt) summaries.set(summary.run_id, summary);
    } catch {
      // not a saved run
    }
  }
  return [...summaries.values()].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
}

const index = indexFile<RunSummary>({ path: () => join(storeDir(), "index.json"), idField: "run_id", rebuild: rebuildIndex });

export async function readSavedRun(runId: string): Promise<SavedRun | null> {
  await settleStore();
  const saved = await readOwnedJson<SavedRun>(storeDir(), runId, ".json", savedRunId);
  if (saved && !Array.isArray(saved.traceEvents)) throw new EvidenceCorruptError(`The saved run ${runId}`, "it does not have the expected structure");
  return saved;
}

/** Stores the record and its line in the run list. Part of the current store transaction. */
export async function writeSavedRun(saved: SavedRun): Promise<void> {
  await writeOwnedJson(storeDir(), saved.runRecord.run_id, ".json", savedRunId, saved);
  await index.put(buildRunSummary(saved));
}

/** Removes the saved run and its line in the run list. */
export async function removeSavedRun(runId: string): Promise<boolean> {
  const removed = await removeOwnedJson<SavedRun>(storeDir(), runId, ".json", savedRunId);
  await index.remove(runId);
  return removed;
}

/** A finished run keeps a failed or degraded verdict; anything else is completed. */
export function terminalStatus(status: RunRecord["status"] | undefined): RunRecord["status"] {
  return status === "failed" || status === "degraded" ? status : "completed";
}

// ── File-backed implementation ────────────────────────────────────────────────

export const fileRunStore: RunStore = {

  async createRun(runRecord: RunRecord): Promise<SaveRunResult> {
    const run_id = runRecord.run_id;
    return lockedOr(run_id, (warning) => ({ saved: false, run_id, warning }), async () => {

      try {
        const now = new Date().toISOString();
        const saved: SavedRun = {
          runRecord,
          traceEvents: [],
          toolCalls: [],
          evalResults: [],
          artifactRefs: runRecord.artifact_refs ?? [],
          createdAt: now,
          updatedAt: now,
        };

        await writeSavedRun(saved);

        return { saved: true, run_id };
      } catch (err) {
        const warning = err instanceof Error ? err.message : "Unknown persistence error";
        return { saved: false, run_id, warning };
      }
    });
  },

  async appendTraceEvent(runId: string, event: TraceEvent): Promise<AppendResult> {
    return lockedOr(runId, (warning) => ({ appended: false, run_id: runId, warning }), async () => {
      try {
        const saved = await readSavedRun(runId);
        if (!saved) {
          return { appended: false, run_id: runId, warning: `Run ${runId} not found.` };
        }

        // Idempotency: skip duplicate event_ids.
        const exists = saved.traceEvents.some((e) => e.event_id === event.event_id);
        if (!exists) {
          saved.traceEvents.push(event);
        }

        saved.updatedAt = new Date().toISOString();
        await writeSavedRun(saved);

        return { appended: !exists, run_id: runId };
      } catch (err) {
        const warning = err instanceof Error ? err.message : "Unknown persistence error";
        return { appended: false, run_id: runId, warning };
      }
    });
  },

  async appendToolCallRecord(runId: string, toolCall: ToolCallRecord): Promise<AppendResult> {
    return lockedOr(runId, (warning) => ({ appended: false, run_id: runId, warning }), async () => {
      try {
        const saved = await readSavedRun(runId);
        if (!saved) {
          return { appended: false, run_id: runId, warning: `Run ${runId} not found.` };
        }

        // Idempotency: skip duplicate tool_call_ids.
        const exists = saved.toolCalls.some((tc) => tc.tool_call_id === toolCall.tool_call_id);
        if (!exists) {
          saved.toolCalls.push(toolCall);
        }

        saved.updatedAt = new Date().toISOString();
        await writeSavedRun(saved);

        return { appended: !exists, run_id: runId };
      } catch (err) {
        const warning = err instanceof Error ? err.message : "Unknown persistence error";
        return { appended: false, run_id: runId, warning };
      }
    });
  },

  async appendEvalResult(runId: string, evalResult: EvalResult): Promise<AppendResult> {
    return lockedOr(runId, (warning) => ({ appended: false, run_id: runId, warning }), async () => {
      try {
        const saved = await readSavedRun(runId);
        if (!saved) {
          return { appended: false, run_id: runId, warning: `Run ${runId} not found.` };
        }

        // Idempotency: skip duplicate eval_ids.
        const exists = saved.evalResults.some((e) => e.eval_id === evalResult.eval_id);
        if (!exists) {
          saved.evalResults.push(evalResult);
        }

        saved.updatedAt = new Date().toISOString();
        await writeSavedRun(saved);

        return { appended: !exists, run_id: runId };
      } catch (err) {
        const warning = err instanceof Error ? err.message : "Unknown persistence error";
        return { appended: false, run_id: runId, warning };
      }
    });
  },

  async completeRun(runId: string, patch: Partial<RunRecord>): Promise<boolean> {
    return lockedOr(runId, () => false, async () => {
      try {
        const saved = await readSavedRun(runId);
        if (!saved) return false;

        const finalStatus = terminalStatus(patch.status);

        saved.runRecord = {
          ...saved.runRecord,
          ...patch,
          status: finalStatus,
          completed_at: patch.completed_at ?? new Date().toISOString(),
        };
        saved.updatedAt = new Date().toISOString();

        await writeSavedRun(saved);

        return true;
      } catch {
        return false;
      }
    });
  },

  async failRun(runId: string, patch: Partial<RunRecord>): Promise<boolean> {
    return lockedOr(runId, () => false, async () => {
      try {
        const saved = await readSavedRun(runId);
        if (!saved) return false;

        saved.runRecord = {
          ...saved.runRecord,
          ...patch,
          status: "failed",
          completed_at: patch.completed_at ?? new Date().toISOString(),
        };
        saved.updatedAt = new Date().toISOString();

        await writeSavedRun(saved);

        return true;
      } catch {
        return false;
      }
    });
  },

  async getRun(runId: string): Promise<SavedRun | null> {
    return readSavedRun(runId);
  },

  async listRuns(filters?: { projectId?: string; workflowId?: string; status?: string; limit?: number }): Promise<RunSummary[]> {
    try {
      let entries = await index.read();
      if (filters?.projectId) {
        entries = entries.filter((e) => e.project_id === filters.projectId);
      }
      if (filters?.workflowId) {
        entries = entries.filter((e) => e.workflow_id === filters.workflowId);
      }
      if (filters?.status) {
        entries = entries.filter((e) => e.status === filters.status);
      }
      if (filters?.limit && filters.limit > 0) {
        entries = entries.slice(0, filters.limit);
      }
      return entries;
    } catch {
      return [];
    }
  },

  async deleteRun(runId: string): Promise<boolean> {
    return deleteStoredRun(runId);
  },
};
