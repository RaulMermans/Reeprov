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

import { access, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TraceEvent, ToolCallRecord, EvalResult, RunRecord } from "@/lib/proof-layer/schemas";
import type { AppendResult, RunStore, RunSummary, SavedRun, SaveRunResult } from "./runTypes";
import { buildRunSummary } from "./runSummary";

import { hasDatabaseUrl } from "@/lib/db/client";
import { getReeprovEnv } from "@/lib/config/env";
import { getReeprovHome } from "@/lib/storage/dataPath";
import { withRunLock, writeFileAtomic } from "@/lib/storage/runLock";
import { fileKey, readOwnedJson, removeOwnedJson } from "@/lib/storage/fileKey";
import { contentHashesIn, releaseFileContent } from "@/lib/core/capture/contentStore";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";

// ── Store directory ───────────────────────────────────────────────────────────

function storeDir(): string {
  const base =
    getReeprovEnv("REEPROV_STORE_DIR") ??
    getReeprovEnv("REEPROV_HOME") ??
    getReeprovHome();
  return join(base, "runs");
}

function indexPath(): string {
  return join(storeDir(), "index.json");
}

function runPath(runId: string): string {
  return join(storeDir(), `${fileKey(runId)}.json`);
}

/**
 * Serializes every read-modify-write of one run's files (legacy SavedRun and
 * canonical artifact share this lock). Re-entrant within one call chain.
 */
export function withRunWriteLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  return withRunLock(join(storeDir(), ".locks"), `run_${fileKey(runId)}`, fn);
}

/** Like withRunWriteLock, but a lock failure becomes the method's failure result. */
async function lockedOr<T>(runId: string, onError: (warning: string) => T, fn: () => Promise<T>): Promise<T> {
  try {
    return await withRunWriteLock(runId, fn);
  } catch (err) {
    return onError(err instanceof Error ? err.message : "Unknown persistence error");
  }
}

/** The run index is shared by all runs and has its own lock. */
export function withRunIndexLock<T>(fn: () => Promise<T>): Promise<T> {
  return withRunLock(join(storeDir(), ".locks"), "run_index", fn);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function ensureStoreDir(): Promise<void> {
  const dir = storeDir();
  try {
    await access(dir);
  } catch {
    await mkdir(dir, { recursive: true });
  }
}

async function readIndex(): Promise<RunSummary[]> {
  try {
    const parsed = JSON.parse(await readFile(indexPath(), "utf8")) as unknown;
    if (Array.isArray(parsed)) return parsed as RunSummary[];
  } catch {
    // missing or damaged: the run files are the record, the index is derived
  }
  return rebuildIndex();
}

/** Lists stored runs from their own files, so a lost index never hides evidence. */
async function rebuildIndex(): Promise<RunSummary[]> {
  const names = await readdir(storeDir()).catch(() => [] as string[]);
  const summaries: RunSummary[] = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.endsWith(".canonical.json") || name === "index.json") continue;
    try {
      summaries.push(buildRunSummary(JSON.parse(await readFile(join(storeDir(), name), "utf8")) as SavedRun));
    } catch {
      // not a saved run
    }
  }
  return summaries.sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
}

async function writeIndex(entries: RunSummary[]): Promise<void> {
  await writeFileAtomic(indexPath(), JSON.stringify(entries, null, 2));
}

const savedRunId = (saved: SavedRun) => saved?.runRecord?.run_id;

async function readSavedRun(runId: string): Promise<SavedRun | null> {
  return readOwnedJson<SavedRun>(storeDir(), runId, ".json", savedRunId);
}

/** Removes the saved run, its canonical artifact and its index entry. */
export async function removeRunFiles(runId: string): Promise<boolean> {
  return withRunWriteLock(runId, async () => {
    const artifact = await readOwnedJson<RunArtifact>(storeDir(), runId, ".canonical.json", (a) => a?.identity?.run_id);
    const canonical = await removeOwnedJson<RunArtifact>(storeDir(), runId, ".canonical.json", (a) => a?.identity?.run_id);
    const saved = await removeOwnedJson<SavedRun>(storeDir(), runId, ".json", savedRunId);
    await withRunIndexLock(async () => {
      const existing = await readIndex();
      if (existing.some((e) => e.run_id === runId)) await writeIndex(existing.filter((e) => e.run_id !== runId));
    });
    // With a database, the database decides which payloads are free.
    if (artifact && !hasDatabaseUrl()) await releaseFileContent(contentHashesIn(JSON.stringify(artifact)));
    return canonical || saved;
  });
}

async function writeSavedRun(saved: SavedRun): Promise<void> {
  await writeFileAtomic(runPath(saved.runRecord.run_id), JSON.stringify(saved, null, 2));
}

export async function upsertIndex(summary: RunSummary): Promise<void> {
  await withRunIndexLock(async () => {
    const existing = await readIndex();
    const filtered = existing.filter((e) => e.run_id !== summary.run_id);
    // Prepend so newest/most-recently-updated is first.
    await writeIndex([summary, ...filtered]);
  });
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
        await ensureStoreDir();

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
        await upsertIndex(buildRunSummary(saved));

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
        await upsertIndex(buildRunSummary(saved));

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
        await upsertIndex(buildRunSummary(saved));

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
        await upsertIndex(buildRunSummary(saved));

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
        await upsertIndex(buildRunSummary(saved));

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
        await upsertIndex(buildRunSummary(saved));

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
      let entries = await readIndex();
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
    try {
      return await removeRunFiles(runId);
    } catch {
      return false;
    }
  },
};
