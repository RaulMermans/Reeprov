/**
 * File-backed ingest diagnostics store.
 *
 * Layout:
 *   .reeprov/diagnostics/index.json — array of IngestDiagnostic, newest first
 *
 * Retention: on every write, entries older than DIAGNOSTIC_RETENTION_MS are
 * pruned, and only the MAX_DIAGNOSTICS_PER_PROJECT most recent entries are
 * kept per projectId (entries without a projectId are capped globally).
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { generateDiagnosticId } from "./diagnosticId";
import { redactDiagnosticMessage } from "./redact";
import {
  DIAGNOSTIC_RETENTION_MS,
  MAX_DIAGNOSTICS_PER_PROJECT,
  type DiagnosticStore,
  type IngestDiagnostic,
  type RecordDiagnosticInput,
} from "./diagnosticTypes";

import { writeFileAtomic } from "@/lib/storage/runLock";
import { storeRoot, withStoreTransaction } from "@/lib/storage/storeTransaction";

const indexPath = () => join(storeRoot(), "diagnostics", "index.json");

async function readIndex(): Promise<IngestDiagnostic[]> {
  try {
    const raw = await readFile(indexPath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as IngestDiagnostic[]) : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function writeIndex(entries: IngestDiagnostic[]): Promise<void> {
  await writeFileAtomic(indexPath(), JSON.stringify(entries, null, 2));
}

/** Prunes by age, then caps per-project (or global, for entries with no projectId). */
function applyRetention(entries: IngestDiagnostic[]): IngestDiagnostic[] {
  const cutoff = Date.now() - DIAGNOSTIC_RETENTION_MS;
  const fresh = entries.filter((e) => new Date(e.createdAt).getTime() >= cutoff);

  const counts = new Map<string, number>();
  const kept: IngestDiagnostic[] = [];
  for (const entry of fresh) {
    const key = entry.projectId ?? "__global__";
    const count = counts.get(key) ?? 0;
    if (count >= MAX_DIAGNOSTICS_PER_PROJECT) continue;
    counts.set(key, count + 1);
    kept.push(entry);
  }
  return kept;
}

export const fileDiagnosticStore: DiagnosticStore = {
  async recordDiagnostic(input: RecordDiagnosticInput): Promise<IngestDiagnostic> {
    const diagnostic: IngestDiagnostic = {
      diagnosticId: generateDiagnosticId(),
      integrationId: input.integrationId,
      projectId: input.projectId,
      runId: input.runId,
      eventType: input.eventType,
      category: input.category,
      errorCode: input.errorCode,
      message: redactDiagnosticMessage(input.message),
      schemaPath: input.schemaPath,
      createdAt: new Date().toISOString(),
    };

    await withStoreTransaction(["diagnostics"], async () => writeIndex(applyRetention([diagnostic, ...await readIndex()])));

    return diagnostic;
  },

  async listDiagnostics(filters): Promise<IngestDiagnostic[]> {
    let entries = await readIndex();
    if (filters?.projectId) {
      entries = entries.filter((e) => e.projectId === filters.projectId);
    }
    if (filters?.integrationId) {
      entries = entries.filter((e) => e.integrationId === filters.integrationId);
    }
    if (filters?.limit && filters.limit > 0) {
      entries = entries.slice(0, filters.limit);
    }
    return entries;
  },
};
