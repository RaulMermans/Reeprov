/**
 * Checks and cleans a whole store: `reeprov storage verify | gc | quarantine`.
 *
 * Normal operation does not need these. They are for a store that a disk
 * error, a manual edit or a release before Sprint 29 left with damaged records
 * or unreferenced files.
 */

import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import "@/lib/auth/projectCredentials";
import { CONTENT_KEY, contentHashesIn, FileContentStore, namedInDatabase, namedInFiles } from "@/lib/core/capture/contentStore";
import { computeSha256 } from "@/lib/core/capture/hashing";
import { openArtifact, readStoredArtifact } from "@/lib/core/capture/persistence";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import "@/lib/core/attestation/registry";
import "@/lib/core/capability/persistence";
import "@/lib/core/comparison/persistence";
import "@/lib/core/evals/persistence";
import "@/lib/core/experiment/persistence";
import "@/lib/core/intelligence/persistence";
import "@/lib/core/investigation/persistence";
import "@/lib/core/policyDrift/persistence";
import "@/lib/core/regression/persistence";
import "@/lib/core/releases/persistence";
import "@/lib/core/replay/persistence";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import "@/lib/projects/portability/imports";
import { ensureSchema } from "@/lib/db/migrate";
import { EvidenceCorruptError, fileKey } from "./fileKey";
import { collections } from "./recordCollection";
import { readStored, removeStored, settleStore, storeRoot, withRunTransaction, withStoreTransaction, writeStored } from "./storeTransaction";

export interface StoreProblem {
  kind: "DAMAGED_RECORD" | "DAMAGED_PAYLOAD" | "MISSING_PAYLOAD";
  where: string;
  run_id?: string;
  detail: string;
}

export interface StoreReport {
  backend: "postgres" | "files";
  records_checked: number;
  payloads_checked: number;
  problems: StoreProblem[];
}

const runsDir = () => join(storeRoot(), "runs");
const namesIn = (dir: string) => readdir(dir).catch(() => [] as string[]);

interface StoredRun { where: string; id: string | undefined; text: string }

async function storedRuns(): Promise<StoredRun[]> {
  if (hasDatabaseUrl()) {
    const rows = await getDb()`SELECT run_id, artifact_data #>> '{}' AS text FROM ap_canonical_runs ORDER BY run_id`;
    return rows.map((row) => ({ where: `ap_canonical_runs/${row["run_id"]}`, id: String(row["run_id"]), text: String(row["text"]) }));
  }
  const found: StoredRun[] = [];
  for (const name of (await namesIn(runsDir())).filter((n) => n.endsWith(".canonical.json"))) {
    const text = await readFile(join(runsDir(), name), "utf8").catch(() => null);
    if (text === null) continue; // deleted meanwhile
    // A plain file name is the run id, also when the content says nothing any more.
    const plain = name.slice(0, -".canonical.json".length);
    found.push({ where: join("runs", name), id: idIn(text) ?? (plain.includes("~") ? undefined : plain), text });
  }
  return found;
}

function idIn(text: string): string | undefined {
  try {
    return (JSON.parse(text) as RunArtifact).identity?.run_id;
  } catch {
    return undefined;
  }
}

/** Reads every record and payload, and changes nothing. */
export async function verifyStore(): Promise<StoreReport> {
  if (hasDatabaseUrl()) await ensureSchema();
  else await settleStore();
  const problems: StoreProblem[] = [];
  let records = 0;

  const payloads = await payloadStates();
  for (const [hash, intact] of payloads) {
    if (!intact) problems.push({ kind: "DAMAGED_PAYLOAD", where: hash, detail: "The content does not match its hash." });
  }
  for (const run of await storedRuns()) {
    records += 1;
    try {
      openArtifact(run.text, run.id ?? run.where);
    } catch (error) {
      problems.push({ kind: "DAMAGED_RECORD", where: run.where, run_id: run.id, detail: (error as Error).message });
    }
    for (const hash of contentHashesIn(run.text)) {
      if (!payloads.has(hash)) problems.push({ kind: "MISSING_PAYLOAD", where: run.where, run_id: run.id, detail: `${hash} is not stored.` });
    }
  }
  for (const collection of collections) {
    for (const record of hasDatabaseUrl() ? await collection.rows() : await collection.files()) {
      records += 1;
      if (record.problem) problems.push({ kind: "DAMAGED_RECORD", where: record.path, detail: record.problem });
    }
  }
  return { backend: hasDatabaseUrl() ? "postgres" : "files", records_checked: records, payloads_checked: payloads.size, problems };
}

/** Every stored payload, and whether its content still matches its name. */
async function payloadStates(): Promise<Map<string, boolean>> {
  const states = new Map<string, boolean>();
  const files = new FileContentStore();
  for (const hash of await files.list()) states.set(hash, (await files.get(hash)) !== null);
  if (hasDatabaseUrl()) {
    const sql = getDb();
    for await (const rows of sql`SELECT hash, content FROM ap_content_blobs`.cursor(50)) {
      for (const row of rows) states.set(String(row["hash"]), computeSha256(String(row["content"])) === row["hash"]);
    }
  }
  return states;
}

export interface GcResult {
  applied: boolean;
  unreferenced_payloads: string[];
  /** Database mode: files of an earlier release whose record is in, or was deleted from, the database. */
  leftover_copies: string[];
  /** Database mode: files whose record the database does not know. They may be the only copy and are kept. */
  kept_only_copies: string[];
  temporary_files: string[];
}

/** Younger data can belong to a write that is under way. */
const MIN_AGE_MS = 60 * 60_000;

/** Finds what nothing refers to, and deletes it when `apply` is set. */
export async function collectGarbage({ apply = false, minAgeMs = MIN_AGE_MS }: { apply?: boolean; minAgeMs?: number } = {}): Promise<GcResult> {
  if (hasDatabaseUrl()) await ensureSchema();
  else await settleStore();
  const { leftover, kept } = hasDatabaseUrl() ? await localCopies() : { leftover: [], kept: [] };
  if (apply) for (const path of leftover) await rm(join(storeRoot(), path), { force: true });

  const temporary = await temporaryFiles(storeRoot(), "", minAgeMs);
  if (apply) for (const path of temporary) await rm(join(storeRoot(), path), { force: true });

  // The lock that every payload write and release takes: nothing can start to use a payload meanwhile.
  const unreferenced = await withStoreTransaction([CONTENT_KEY], async () => {
    const files = new FileContentStore();
    const onDisk = new Set(await oldFiles(files, minAgeMs));
    const inDatabase = hasDatabaseUrl()
      ? (await getDb()`SELECT hash FROM ap_content_blobs WHERE created_at <= NOW() - ${minAgeMs / 1000} * INTERVAL '1 second'`).map((row) => String(row["hash"]))
      : [];
    const all = [...new Set([...onDisk, ...inDatabase])];
    const used = await namedInFiles();
    if (hasDatabaseUrl()) for (const hash of await namedInDatabase(all)) used.add(hash);
    const free = all.filter((hash) => !used.has(hash));
    if (apply) {
      if (hasDatabaseUrl() && free.length > 0) await getDb()`DELETE FROM ap_content_blobs WHERE hash = ANY(${free}::text[])`;
      for (const hash of free) if (onDisk.has(hash)) await files.delete(hash);
    }
    return free;
  });
  return { applied: apply, unreferenced_payloads: unreferenced, leftover_copies: leftover, kept_only_copies: kept, temporary_files: temporary };
}

async function oldFiles(files: FileContentStore, minAgeMs: number): Promise<string[]> {
  const old: string[] = [];
  for (const hash of await files.list()) {
    const info = await stat(files.path(hash)).catch(() => null);
    if (info && Date.now() - info.mtimeMs >= minAgeMs) old.push(hash);
  }
  return old;
}

async function localCopies(): Promise<{ leftover: string[]; kept: string[] }> {
  const sql = getDb();
  const leftover: string[] = [];
  const kept: string[] = [];
  const known = async (table: string, column: string) => new Set((await sql`
    SELECT ${sql(column)} AS id FROM ${sql(table)}
    UNION SELECT id FROM ap_deleted_records WHERE kind = ${table}`).map((row) => String(row["id"])));

  const runs = await known("ap_runs", "run_id");
  for (const name of await namesIn(runsDir())) {
    if (!name.endsWith(".json") || name === "index.json") continue;
    const text = await readFile(join(runsDir(), name), "utf8").catch(() => null);
    if (text === null) continue;
    const id = name.endsWith(".canonical.json") ? idIn(text) : savedRunIdIn(text);
    (id !== undefined && runs.has(id) ? leftover : kept).push(join("runs", name));
  }
  for (const collection of collections) {
    const stored = new Set((await collection.rows()).map((row) => row.id));
    const deleted = new Set((await sql`SELECT id FROM ap_deleted_records WHERE kind = ${`ap_${collection.name}`}`).map((row) => String(row["id"])));
    for (const file of await collection.files()) {
      const path = file.path.slice(storeRoot().length + 1);
      (file.id !== undefined && (stored.has(file.id) || deleted.has(file.id)) ? leftover : kept).push(path);
    }
  }
  return { leftover, kept };
}

function savedRunIdIn(text: string): string | undefined {
  try {
    return (JSON.parse(text) as { runRecord?: { run_id?: string } }).runRecord?.run_id;
  } catch {
    return undefined;
  }
}

/** What an atomic write leaves when the process is killed before its rename. */
async function temporaryFiles(root: string, below: string, minAgeMs: number): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, below), { withFileTypes: true }).catch(() => [])) {
    const path = join(below, entry.name);
    if (entry.isDirectory()) found.push(...await temporaryFiles(root, path, minAgeMs));
    else if (/\.\d+\.[a-z0-9]+\.tmp$/.test(entry.name)) {
      const info = await stat(join(root, path)).catch(() => null);
      if (info && Date.now() - info.mtimeMs >= minAgeMs) found.push(path);
    }
  }
  return found;
}

/**
 * Takes a damaged canonical record out of use and keeps it for inspection.
 * Reads then answer from the plain run record, which has no replayable calls.
 */
export async function quarantineRun(runId: string): Promise<{ reason: string }> {
  return withRunTransaction(runId, async () => {
    let stored: unknown;
    let reason: string | undefined;
    try {
      stored = await readStoredArtifact(runId);
      if (!stored) throw new Error(`Run ${runId} has no canonical record.`);
      openArtifact(stored, runId);
    } catch (error) {
      if (!(error instanceof EvidenceCorruptError)) throw error;
      reason = error.message;
    }
    if (reason === undefined) throw new Error(`The recorded evidence of run ${runId} is intact. Only a damaged record can be quarantined.`);
    if (hasDatabaseUrl()) {
      await getDb()`
        INSERT INTO ap_quarantined_records (kind, id, data, reason)
        SELECT 'ap_canonical_runs', run_id, artifact_data #>> '{}', ${reason} FROM ap_canonical_runs WHERE run_id = ${runId}`;
      await getDb()`DELETE FROM ap_canonical_runs WHERE run_id = ${runId}`;
      return { reason };
    }
    const path = join(runsDir(), `${fileKey(runId)}.canonical.json`);
    await writeStored(join(storeRoot(), "quarantine", `${fileKey(runId)}.canonical.json.${Date.now()}`), await readStored(path));
    await removeStored(path);
    return { reason };
  });
}
