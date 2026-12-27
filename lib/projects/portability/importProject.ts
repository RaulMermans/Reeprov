/**
 * Brings an archive into this store: all of it in one transaction, or nothing.
 *
 * Ids are never changed. Hashes, signatures and decisions name them, so a
 * record under another id would be another record. An id that is taken by
 * something else therefore stops the import.
 */

import { ApiError } from "@/lib/api/errors";
import { getContentStore } from "@/lib/core/capture/contentStore";
import { restoreRun } from "@/lib/core/capture/persistence";
import { getIntegrationStore, getRunStore } from "@/lib/db/getStores";
import { storing } from "@/lib/ingest/storeRunEvidence";
import { faultPoint } from "@/lib/storage/faultPoint";
import { checkContents } from "./check";
import { maxArchiveBytes, readArchive, refused, type ProjectArchive } from "./format";
import { projectOrigins, saveProjectOrigins } from "./imports";
import { collectionOf, RECORD_KINDS, type RecordKind } from "./kinds";

/** Kinds that can belong to no project. An identical one is used as it is. */
const SHARED: ReadonlySet<RecordKind> = new Set(["eval_suite", "eval_dataset", "gate_policy"]);

export interface ImportResult {
  project_id: string;
  /** VALID answers a dry run that would have succeeded. */
  status: "IMPORTED" | "ALREADY_IMPORTED" | "VALID";
  digest: string;
  counts: Record<string, number>;
  missing_references: ProjectArchive["missing_references"];
  omitted: ProjectArchive["omitted"];
}

const conflict = (code: string, message: string, conflicts?: string[]) => new ApiError(409, code, message, true, conflicts && { conflicts });
const isJson = (text: string) => { try { JSON.parse(text); return true; } catch { return false; } };

/** `dryRun` checks everything, id conflicts included, and stores nothing. */
export async function importProject(text: string, { dryRun = false }: { dryRun?: boolean } = {}): Promise<ImportResult> {
  if (Buffer.byteLength(text) > maxArchiveBytes()) throw refused("archive_too_large", `The archive is larger than this server accepts (${maxArchiveBytes() / 1024 / 1024} MB, REEPROV_MAX_ARCHIVE_MB).`, 413);
  const archive = readArchive(text);
  const { runs, payloads, records } = checkContents(archive);
  const { projectId } = archive.project;
  const result: Omit<ImportResult, "status"> = {
    project_id: projectId, digest: archive.digest, counts: archive.counts, missing_references: archive.missing_references, omitted: archive.omitted,
  };

  const undo = new ApiError(500, "dry_run", "Undoes a dry run.", false);
  try {
    return await storing([`integration:${projectId}`, `project:${projectId}`], async () => {
      if (await getIntegrationStore().getIntegrationByProjectId(projectId)) {
        // The answer to the first request can get lost. A repeat is then no conflict.
        if ((await projectOrigins(projectId)).at(-1)?.archive_digest === archive.digest) return { ...result, status: "ALREADY_IMPORTED" as const };
        throw conflict("project_exists", `Project '${projectId}' already exists here. An import never merges into a project; delete it first or use another server.`);
      }
      if ((await getRunStore().listRuns({ projectId, limit: 1 })).length > 0) throw conflict("project_exists", `This store already holds runs of project '${projectId}'.`);

      const taken: string[] = [];
      const content = getContentStore();
      for (const text of payloads.values()) await content.put(text, isJson(text) ? "application/json" : "text/plain");
      for (const [id, run] of runs) if (!(await restoreRun(run.saved, run.canonical))) taken.push(`run '${id}'`);
      faultPoint("import.after_runs");
      for (const kind of RECORD_KINDS) {
        const collection = collectionOf(kind);
        for (const [id, record] of records[kind]) {
          const outcome = await collection.insertNew(record);
          if (outcome === "TAKEN" || (outcome === "SAME" && !SHARED.has(kind))) taken.push(`${kind} '${id}'`);
        }
      }
      if (taken.length > 0) {
        throw conflict("import_conflict", `${taken.length} id(s) are already used here by other records: ${taken.slice(0, 5).join(", ")}. Nothing was imported.`, taken.slice(0, 100));
      }
      await getIntegrationStore().restoreIntegration(archive.project);
      await saveProjectOrigins(projectId, [...archive.origins, { archive_digest: archive.digest, exported_at: archive.exported_at, imported_at: new Date().toISOString() }]);
      if (dryRun) throw undo;
      return { ...result, status: "IMPORTED" as const };
    });
  } catch (error) {
    if (error === undo) return { ...result, status: "VALID" };
    throw error;
  }
}
