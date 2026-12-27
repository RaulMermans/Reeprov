/** Writes a project archive. See format.ts and docs/operations/project-portability.md. */

import { ApiError } from "@/lib/api/errors";
import { getContentStore } from "@/lib/core/capture/contentStore";
import { openArtifact, readStoredArtifact } from "@/lib/core/capture/persistence";
import { DEFAULT_CAPTURE_POLICY } from "@/lib/core/capture/policy";
import { sanitizeCanonicalRecord } from "@/lib/core/capture/redaction";
import { hasDatabaseUrl, runInSnapshot } from "@/lib/db/client";
import { getIntegrationStore, getRunStore } from "@/lib/db/getStores";
import { ensureSchema } from "@/lib/db/migrate";
import { withRunTransaction } from "@/lib/storage/storeTransaction";
import packageJson from "@/package.json";
import { checkContents, readEntry } from "./check";
import { ARCHIVE_FORMAT, ARCHIVE_VERSION, archiveDigest, archivedProjectSchema, countKinds, entryOf, keyText, plain, type ArchiveEntry, type ProjectArchive } from "./format";
import { projectOrigins } from "./imports";
import { collectionOf, missingReferences, noRecords, payloadsOf, RECORD_KINDS, selectProject, type ArchivedRun } from "./kinds";

export interface ExportOptions {
  /** Leave out records that cannot be read or passed on, and say which. Without it such a record stops the export. */
  allowIncomplete?: boolean;
}

export async function exportProject(projectId: string, options: ExportOptions = {}): Promise<ProjectArchive> {
  if (!hasDatabaseUrl()) return collect(projectId, options);
  await ensureSchema();
  return runInSnapshot(() => collect(projectId, options));
}

async function readRun(runId: string): Promise<ArchivedRun | null> {
  const read = async () => {
    const saved = await getRunStore().getRun(runId);
    if (!saved) return null; // deleted meanwhile
    const stored = await readStoredArtifact(runId);
    return { saved, canonical: stored ? openArtifact(stored, runId) : null };
  };
  return hasDatabaseUrl() ? read() : withRunTransaction(runId, read);
}

async function collect(projectId: string, { allowIncomplete = false }: ExportOptions): Promise<ProjectArchive> {
  const integration = await getIntegrationStore().getIntegrationByProjectId(projectId);
  if (!integration) throw new ApiError(404, "project_not_found", `Project '${projectId}' not found.`, true);
  const omitted: ProjectArchive["omitted"] = [];
  const omit = (kind: string, id: string, reason: string) => omitted.push({ kind, id, reason });

  // Decisions first and runs last: on files, where nothing holds the whole store
  // still, every run that a decision names was then there before it.
  const all = noRecords();
  for (const kind of RECORD_KINDS) {
    const collection = collectionOf(kind);
    for (const file of hasDatabaseUrl() ? await collection.rows() : await collection.files()) {
      if (file.problem) omit(kind, file.id ?? file.path, `It is damaged (${file.problem}) and may belong to this project.`);
    }
    for (const [id, record] of await collection.records()) (all[kind] as Map<string, unknown>).set(id, record);
  }
  const runs = new Map<string, ArchivedRun>();
  for (const { run_id } of await getRunStore().listRuns({ projectId })) {
    try {
      const run = await readRun(run_id);
      if (run) runs.set(run_id, run);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      omit("run", run_id, "It is damaged.");
    }
  }

  // Everything goes through the importer's own reader, one record at a time, so that a refusal has a name.
  const entries: ArchiveEntry[] = [];
  const kept = { runs: new Map<string, ArchivedRun>(), payloads: new Map<string, string>(), records: noRecords() };
  const add = (kind: string, id: string, value: unknown) => {
    const entry = entryOf(kind, id, value);
    try {
      readEntry(projectId, entry, kept);
      entries.push(entry);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      omit(kind, id, error.message);
    }
  };
  for (const [id, run] of [...runs].sort(byId)) add("run", id, run);
  for (const hash of [...new Set([...kept.runs.values()].flatMap(payloadsOf))].sort()) {
    const content = await getContentStore().get(hash);
    if (content !== null) add("payload", hash, { content });
  }
  // Twice: a record left out can be the only one that used a shared suite.
  const candidates = selectProject(projectId, all, kept.runs);
  for (const kind of RECORD_KINDS) for (const [id, record] of [...(candidates[kind] as Map<string, unknown>)].sort(byId)) add(kind, id, record);
  const chosen = selectProject(projectId, kept.records, kept.runs);
  const final = entries.filter((e) => e.kind === "run" || e.kind === "payload" || chosen[e.kind as keyof typeof chosen].has(e.id));

  if (omitted.length > 0 && !allowIncomplete) {
    const names = omitted.slice(0, 5).map((o) => `${keyText(o)}: ${o.reason}`).join(" ");
    throw new ApiError(409, "export_incomplete", `${omitted.length} record(s) cannot be exported. ${names} Repair or remove them, or export without them with allow_incomplete.`, true, { omitted });
  }

  const { integrationId: _id, ingestKeyHash: _hash, ingestKeyPreview: _preview, ...project } = integration;
  const archive: Omit<ProjectArchive, "digest"> = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exported_at: new Date().toISOString(),
    source: { reeprov_version: packageJson.version, backend: hasDatabaseUrl() ? "postgres" : "files" },
    project: archivedProjectSchema.parse(sanitizeCanonicalRecord(plain(project), DEFAULT_CAPTURE_POLICY)),
    origins: await projectOrigins(projectId),
    missing_references: missingReferences(chosen, kept.runs, kept.payloads),
    omitted,
    counts: countKinds(final),
    entries: final,
  };
  checkContents(archive);
  return { ...archive, digest: archiveDigest(archive) };
}

const byId = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);
