/**
 * File-backed integration registry store.
 *
 * Layout:
 *   .reeprov/integrations/
 *     index.json            — array of ProjectIntegration, newest first
 *     {integrationId}.json  — full ProjectIntegration
 *
 * This implementation is swappable: callers depend only on IntegrationStore.
 * Fails gracefully if the filesystem is read-only (e.g. Vercel production).
 */

import { readdir, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { generateIntegrationId } from "./integrationId";
import { generateRawIngestKey, hashIngestKey, previewIngestKey } from "./ingestKey";
import {
  type CreateIntegrationInput,
  type IntegrationLanguage,
  type IntegrationMode,
  type IntegrationStatus,
  type IntegrationStore,
  type ProjectIntegration,
  type UpdateIntegrationInput,
} from "./integrationTypes";

import { readOwnedJson, removeOwnedJson, writeOwnedJson } from "@/lib/storage/fileKey";
import { indexFile, settleStore, storeRoot, withStoreTransaction } from "@/lib/storage/storeTransaction";

// ── Store directory ───────────────────────────────────────────────────────────

const storeDir = () => join(storeRoot(), "integrations");
const idOf = (saved: ProjectIntegration) => saved?.integrationId;

/**
 * Every change reads the store, then writes it. Unserialized, a run arriving
 * while a key is revoked could write the old key back.
 */
const locked = <A extends unknown[], T>(change: (...args: A) => Promise<T>) =>
  (...args: A): Promise<T> => withStoreTransaction(["integrations"], () => change(...args));

// ── Helpers ───────────────────────────────────────────────────────────────────

const index = indexFile<ProjectIntegration>({
  path: () => join(storeDir(), "index.json"),
  idField: "integrationId",
  async rebuild() {
    const names = await readdir(storeDir()).catch(() => [] as string[]);
    const saved = await Promise.all(names.filter((name) => name.endsWith(".json") && name !== "index.json").map(async (name) => {
      try {
        const value = JSON.parse(await readFile(join(storeDir(), name), "utf8")) as ProjectIntegration;
        return typeof value.projectId === "string" ? [value] : [];
      } catch {
        return [];
      }
    }));
    const found = saved.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // A damaged list with nothing to rebuild it from must not look like a store without projects.
    if (found.length === 0 && await stat(join(storeDir(), "index.json")).catch(() => null)) {
      throw new Error("The list of projects is damaged and no project file is left to rebuild it from. Restore the integrations folder from a backup.");
    }
    return found;
  },
});
const readIndex = index.read;

async function readSavedIntegration(integrationId: string): Promise<ProjectIntegration | null> {
  await settleStore();
  return readOwnedJson<ProjectIntegration>(storeDir(), integrationId, ".json", idOf);
}

async function writeSavedIntegration(integration: ProjectIntegration): Promise<void> {
  await writeOwnedJson(storeDir(), integration.integrationId, ".json", idOf, integration);
  await index.put(integration);
}

// ── File-backed implementation ────────────────────────────────────────────────

export const fileIntegrationStore: IntegrationStore = {

  createIntegration: locked(async (input: CreateIntegrationInput): Promise<ProjectIntegration> => {

    const now = new Date().toISOString();
    const integrationId = generateIntegrationId();

    const integration: ProjectIntegration = {
      integrationId,
      projectId: input.projectId,
      projectName: input.projectName,
      description: input.description,
      defaultWorkflowId: input.defaultWorkflowId,
      repositoryUrl: input.repositoryUrl,
      language: input.language,
      framework: input.framework,
      status: "waiting_for_first_event",
      mode: input.mode ?? "trace_sdk",
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await writeSavedIntegration(integration);

    return integration;
  }),

  restoreIntegration: locked(async (record): Promise<ProjectIntegration> => {
    const integration = { ...record, integrationId: generateIntegrationId() };
    await writeSavedIntegration(integration);
    return integration;
  }),

  async listIntegrations(filters): Promise<ProjectIntegration[]> {
    let entries = await readIndex();
    if (filters?.projectId) {
      entries = entries.filter((e) => e.projectId === filters.projectId);
    }
    if (filters?.status) {
      entries = entries.filter((e) => e.status === filters.status);
    }
    if (filters?.mode) {
      entries = entries.filter((e) => e.mode === filters.mode);
    }
    if (filters?.language) {
      entries = entries.filter((e) => e.language === filters.language);
    }
    if (filters?.limit && filters.limit > 0) {
      entries = entries.slice(0, filters.limit);
    }
    return entries;
  },

  async getIntegration(integrationId: string): Promise<ProjectIntegration | null> {
    return readSavedIntegration(integrationId);
  },

  async getIntegrationByProjectId(projectId: string): Promise<ProjectIntegration | null> {
    try {
      const all = await readIndex();
      const match = all.find((e) => e.projectId === projectId);
      if (!match) return null;
      return readSavedIntegration(match.integrationId);
    } catch {
      return null;
    }
  },

  updateIntegration: locked(async (integrationId: string, patch: UpdateIntegrationInput): Promise<ProjectIntegration | null> => {
    try {
      const saved = await readSavedIntegration(integrationId);
      if (!saved) return null;

      const updated: ProjectIntegration = {
        ...saved,
        ...(patch.projectName !== undefined ? { projectName: patch.projectName } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.defaultWorkflowId !== undefined ? { defaultWorkflowId: patch.defaultWorkflowId } : {}),
        ...(patch.repositoryUrl !== undefined ? { repositoryUrl: patch.repositoryUrl } : {}),
        ...(patch.language !== undefined ? { language: patch.language } : {}),
        ...(patch.framework !== undefined ? { framework: patch.framework } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        updatedAt: new Date().toISOString(),
      };

      await writeSavedIntegration(updated);
      return updated;
    } catch {
      return null;
    }
  }),

  deleteIntegration: locked(async (integrationId: string): Promise<boolean> => {
    try {
      await index.remove(integrationId);
      return await removeOwnedJson<ProjectIntegration>(storeDir(), integrationId, ".json", idOf);
    } catch {
      return false;
    }
  }),

  recordEventSeen: locked(async (
    projectId: string,
    opts: { runId?: string; runStatus?: string },
  ): Promise<ProjectIntegration | null> => {
    try {
      const all = await readIndex();
      const match = all.find((e) => e.projectId === projectId);

      if (!match) {
        // Auto-create a lightweight integration for this project.
        const now = new Date().toISOString();
        const integrationId = generateIntegrationId();
        const newIntegration: ProjectIntegration = {
          integrationId,
          projectId,
          projectName: projectId,
          status: "receiving_events",
          mode: "trace_sdk",
          lastEventAt: now,
          lastRunId: opts.runId,
          lastRunStatus: opts.runStatus,
          runCount: opts.runId ? 1 : 0,
          createdAt: now,
          updatedAt: now,
        };
        await writeSavedIntegration(newIntegration);
        return newIntegration;
      }

      // Update existing integration.
      const saved = await readSavedIntegration(match.integrationId);
      if (!saved) return null;

      const now = new Date().toISOString();
      const isNewRun = opts.runId && opts.runId !== saved.lastRunId;

      const updated: ProjectIntegration = {
        ...saved,
        status: "receiving_events",
        lastEventAt: now,
        ...(opts.runId ? { lastRunId: opts.runId } : {}),
        ...(opts.runStatus ? { lastRunStatus: opts.runStatus } : {}),
        runCount: isNewRun ? saved.runCount + 1 : saved.runCount,
        updatedAt: now,
      };

      await writeSavedIntegration(updated);
      return updated;
    } catch {
      return null;
    }
  }),

  generateIngestKey: locked(async (integrationId: string): Promise<{ integration: ProjectIntegration; rawKey: string } | null> => {
    const saved = await readSavedIntegration(integrationId);
    if (!saved) return null;

    const rawKey = generateRawIngestKey();
    const updated: ProjectIntegration = {
      ...saved,
      ingestKeyHash: hashIngestKey(rawKey),
      ingestKeyPreview: previewIngestKey(rawKey),
      updatedAt: new Date().toISOString(),
    };

    await writeSavedIntegration(updated);
    return { integration: updated, rawKey };
  }),

  revokeIngestKey: locked(async (integrationId: string): Promise<ProjectIntegration | null> => {
    const saved = await readSavedIntegration(integrationId);
    if (!saved) return null;

    const updated: ProjectIntegration = {
      ...saved,
      ingestKeyHash: undefined,
      ingestKeyPreview: undefined,
      updatedAt: new Date().toISOString(),
    };

    await writeSavedIntegration(updated);
    return updated;
  }),

  async findByIngestKeyHash(hash: string): Promise<ProjectIntegration | null> {
    const all = await readIndex();
    const match = all.find((e) => e.ingestKeyHash === hash);
    if (!match) return null;
    return readSavedIntegration(match.integrationId);
  },
};

// ── Auto-create helper for ingestion pipeline ─────────────────────────────────

/**
 * Called from ingestion routes to keep integration status up-to-date.
 * Non-fatal: errors are logged but never propagate to callers.
 */
export async function touchIntegrationForProject(
  projectId: string,
  opts: { runId?: string; runStatus?: string } = {},
): Promise<void> {
  try {
    await fileIntegrationStore.recordEventSeen(projectId, opts);
  } catch (err) {
    console.error("[integrations] touchIntegrationForProject error:", err);
  }
}

// ── Type re-exports ───────────────────────────────────────────────────────────

export type {
  ProjectIntegration,
  CreateIntegrationInput,
  UpdateIntegrationInput,
  IntegrationStatus,
  IntegrationMode,
  IntegrationLanguage,
};
