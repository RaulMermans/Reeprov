/**
 * Maps a record id to a file name.
 *
 * Lower-case ids made only of safe characters map to themselves. Any other id
 * gets a hash suffix: stripping characters would send "a.b" and "ab" to one
 * file, and a case-insensitive file system (the macOS and Windows default)
 * would do the same with "Run-1" and "run-1".
 *
 * Earlier releases used other names. Reads still find those files, and the
 * next write of the record moves it to its own name.
 */

import { createHash } from "node:crypto";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { ApiError } from "@/lib/api/apiError";
import { readStored, removeStored, writeStored } from "./storeTransaction";

const MAX_PLAIN_LENGTH = 180;

/** Stored evidence that is there and cannot be trusted. Never the same as "not found". */
export class EvidenceCorruptError extends ApiError {
  constructor(what: string, reason: string) {
    super(409, "evidence_corrupted", `${what} is damaged: ${reason}. It cannot be used. Restore it from a backup, or see "reeprov storage verify".`, false);
    this.name = "EvidenceCorruptError";
  }
}

export function fileKey(id: string): string {
  const safe = id.replace(/[^a-z0-9_@-]/gi, "");
  if (safe === id && id.length > 0 && id.length <= MAX_PLAIN_LENGTH && id === id.toLowerCase()) return id;
  // "~" is never produced by the plain branch, so the two cannot collide.
  return `${safe.slice(0, 80)}~${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
}

/** File names that earlier releases used for the same id, newest scheme first. */
function legacyFileKeys(id: string): string[] {
  const names = [id.replace(/[^a-z0-9_@-]/gi, ""), id.replace(/[^a-z0-9_-]/gi, "")];
  return [...new Set(names)].filter((name) => name.length > 0 && name !== fileKey(id));
}

type IdOf<T> = (value: T) => string | undefined;

async function readJson<T>(path: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await readStored(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new EvidenceCorruptError("A stored record", "it is not valid JSON");
  }
}

/**
 * Reads the JSON file that belongs to `id`. The stored id must match: that
 * keeps a legacy file shared by two colliding ids, and a case-insensitive
 * file system, from answering with another record. A file that is there and
 * cannot be read as JSON is an EvidenceCorruptError.
 */
export async function readOwnedJson<T>(dir: string, id: string, suffix: string, idOf: IdOf<T>): Promise<T | null> {
  for (const name of [fileKey(id), ...legacyFileKeys(id)]) {
    const value = await readJson<T>(join(dir, `${name}${suffix}`));
    if (value !== undefined && idOf(value) === id) return value;
  }
  return null;
}

/**
 * Writes the record under its own name. A file that an earlier release left
 * under a shared name is moved first when it holds another record, and removed
 * when it holds an older copy of this one.
 */
export async function writeOwnedJson<T>(dir: string, id: string, suffix: string, idOf: IdOf<T>, value: T): Promise<void> {
  const own = `${fileKey(id)}${suffix}`;
  const occupant = await readJson<T>(join(dir, own)).catch(() => undefined);
  const other = occupant === undefined ? undefined : idOf(occupant);
  if (other !== undefined && other !== id) await moveAside(join(dir, own), join(dir, `${fileKey(other)}${suffix}`));
  for (const legacy of legacyFileKeys(id)) {
    const path = join(dir, `${legacy}${suffix}`);
    const old = await readJson<T>(path).catch(() => undefined);
    if (old !== undefined && idOf(old) === id) await removeStored(path);
  }
  await writeStored(join(dir, own), JSON.stringify(value, null, 2));
}

/** At once, not with the transaction: the other record keeps its content whatever happens to this write. */
async function moveAside(from: string, to: string): Promise<void> {
  if (await readStored(to).then(() => true, () => false)) return; // it already has its own, newer file
  await rename(from, to);
}

/** Deletes every file that belongs to `id`. Returns whether one existed. */
export async function removeOwnedJson<T>(dir: string, id: string, suffix: string, idOf: IdOf<T>): Promise<boolean> {
  let removed = false;
  for (const name of [fileKey(id), ...legacyFileKeys(id)]) {
    const path = join(dir, `${name}${suffix}`);
    let value: T | undefined;
    try {
      value = await readJson<T>(path);
    } catch (error) {
      // A damaged file under this id's own name can only be this record. Deleting it is what was asked.
      if (!(error instanceof EvidenceCorruptError) || name !== fileKey(id)) continue;
      await removeStored(path);
      removed = true;
      continue;
    }
    if (value === undefined || idOf(value) !== id) continue;
    await removeStored(path);
    removed = true;
  }
  return removed;
}
