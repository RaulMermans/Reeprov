/**
 * File-backed workflow registry store.
 *
 * Layout:
 *   .reeprov/workflows/
 *     index.json            — array of SavedWorkflowSummary, newest first
 *     {registryId}.json     — full SavedWorkflowSpec
 *
 * This implementation is swappable: callers depend only on WorkflowStore.
 * A damaged entry is an error when it is read, never "not found".
 *
 * Deduplication:
 *   If a workflow with the same workflowId + sourceReportId already exists,
 *   saveWorkflow() updates/replaces the existing entry rather than creating
 *   a duplicate. Entries with no sourceReportId are treated as unique by
 *   registryId (callers control identity).
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { generateRegistryId } from "./workflowId";
import {
  buildWorkflowSummary,
  type SavedWorkflowSpec,
  type SavedWorkflowSummary,
  type SaveWorkflowInput,
  type WorkflowRegistryStatus,
  type WorkflowStore,
} from "./workflowTypes";

import { readOwnedJson, removeOwnedJson, writeOwnedJson } from "@/lib/storage/fileKey";
import { indexFile, settleStore, storeRoot, withStoreTransaction } from "@/lib/storage/storeTransaction";

// ── Store directory ───────────────────────────────────────────────────────────

const storeDir = () => join(storeRoot(), "workflows");
const registryIdOf = (saved: SavedWorkflowSpec) => saved?.registryId;

async function rebuildIndex(): Promise<SavedWorkflowSummary[]> {
  const summaries: SavedWorkflowSummary[] = [];
  for (const name of await readdir(storeDir()).catch(() => [] as string[])) {
    if (!name.endsWith(".json") || name === "index.json") continue;
    try {
      summaries.push(buildWorkflowSummary(JSON.parse(await readFile(join(storeDir(), name), "utf8")) as SavedWorkflowSpec));
    } catch {
      // not a readable entry
    }
  }
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const index = indexFile<SavedWorkflowSummary>({ path: () => join(storeDir(), "index.json"), idField: "registryId", rebuild: rebuildIndex });

async function readSavedWorkflow(registryId: string): Promise<SavedWorkflowSpec | null> {
  await settleStore();
  return readOwnedJson<SavedWorkflowSpec>(storeDir(), registryId, ".json", registryIdOf);
}

async function writeSavedWorkflow(saved: SavedWorkflowSpec): Promise<void> {
  await writeOwnedJson(storeDir(), saved.registryId, ".json", registryIdOf, saved);
  await index.put(buildWorkflowSummary(saved));
}

/** Finding an entry and replacing it must not be separated, or one report gets two entries. */
export const workflowLock = (workflowId: string): string => `workflow:${workflowId}`;

// ── Find existing by deduplication key ───────────────────────────────────────

async function findExistingByDedupeKey(
  workflowId: string,
  sourceReportId: string | undefined,
): Promise<SavedWorkflowSummary | null> {
  if (!sourceReportId) return null;
  return (await index.read()).find(
    (e) => e.workflowId === workflowId && e.sourceReportId === sourceReportId,
  ) ?? null;
}

// ── File-backed implementation ────────────────────────────────────────────────

export const fileWorkflowStore: WorkflowStore = {

  async saveWorkflow(input: SaveWorkflowInput): Promise<SavedWorkflowSpec> {
    return withStoreTransaction([workflowLock(input.workflowId)], async () => {
    const now = new Date().toISOString();

    // Deduplication: if same workflowId + sourceReportId exists, replace it.
    const existing = await findExistingByDedupeKey(input.workflowId, input.sourceReportId);
    const registryId = existing?.registryId ?? generateRegistryId();
    const createdAt = existing ? (await readSavedWorkflow(registryId))?.createdAt ?? now : now;

    const saved: SavedWorkflowSpec = {
      registryId,
      workflowId: input.workflowId,
      projectId: input.projectId,
      projectName: input.projectName,
      name: input.name,
      description: input.spec.description,
      version: input.spec.version ?? "1.0",
      architectureType: input.spec.architecture_type,
      source: input.source,
      confidence: input.confidence,
      status: input.status,
      sourceReportId: input.sourceReportId,
      sourceReconstructionId: input.sourceReconstructionId,
      evidencePaths: input.evidencePaths,
      missingFields: input.missingFields,
      missingLinks: input.missingLinks,
      createdAt,
      updatedAt: now,
      spec: input.spec,
    };

    await writeSavedWorkflow(saved);
    return saved;
    });
  },

  async listWorkflows(filters): Promise<SavedWorkflowSummary[]> {
    const { limit, ...fields } = filters ?? {};
    const wanted = Object.entries(fields).filter(([, value]) => value);
    const entries = (await index.read()).filter((e) => wanted.every(([field, value]) => e[field as keyof SavedWorkflowSummary] === value));
    return limit && limit > 0 ? entries.slice(0, limit) : entries;
  },

  getWorkflow: readSavedWorkflow,

  async getWorkflowByWorkflowId(workflowId: string): Promise<SavedWorkflowSpec | null> {
    const match = (await index.read()).find((e) => e.workflowId === workflowId);
    return match ? readSavedWorkflow(match.registryId) : null;
  },

  async updateWorkflowStatus(registryId: string, status: WorkflowRegistryStatus): Promise<SavedWorkflowSpec | null> {
    const found = await readSavedWorkflow(registryId);
    if (!found) return null;
    return withStoreTransaction([workflowLock(found.workflowId)], async () => {
      const current = await readSavedWorkflow(registryId);
      if (!current) return null;
      const saved = { ...current, status, updatedAt: new Date().toISOString() };
      await writeSavedWorkflow(saved);
      return saved;
    });
  },

  async deleteWorkflow(registryId: string): Promise<boolean> {
    const found = await readSavedWorkflow(registryId);
    if (!found) return false;
    return withStoreTransaction([workflowLock(found.workflowId)], async () => {
      const removed = await removeOwnedJson<SavedWorkflowSpec>(storeDir(), registryId, ".json", registryIdOf);
      await index.remove(registryId);
      return removed;
    });
  },
};
