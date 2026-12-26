/**
 * Maps a record id to a file name.
 *
 * Ids made only of safe characters map to themselves, so existing stores keep
 * their file names. Any other id gets a hash suffix: stripping characters
 * alone would send "a.b" and "ab" to one file and mix two records.
 */

import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

const MAX_PLAIN_LENGTH = 180;

export function fileKey(id: string): string {
  const safe = id.replace(/[^a-z0-9_@-]/gi, "");
  if (safe === id && id.length > 0 && id.length <= MAX_PLAIN_LENGTH) return id;
  // "~" is never produced by the plain branch, so the two cannot collide.
  return `${safe.slice(0, 80)}~${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
}

/** File names that releases before Sprint 26 used for the same id. */
function legacyFileKeys(id: string): string[] {
  const names = [id.replace(/[^a-z0-9_@-]/gi, ""), id.replace(/[^a-z0-9_-]/gi, "")];
  return [...new Set(names)].filter((name) => name.length > 0 && name !== fileKey(id));
}

/**
 * Reads the JSON file that belongs to `id`. The stored id must match: that
 * keeps a legacy file shared by two colliding ids, and a case-insensitive
 * file system, from answering with another record.
 */
export async function readOwnedJson<T>(
  dir: string,
  id: string,
  suffix: string,
  idOf: (value: T) => string | undefined,
): Promise<T | null> {
  for (const name of [fileKey(id), ...legacyFileKeys(id)]) {
    try {
      const value = JSON.parse(await readFile(join(dir, `${name}${suffix}`), "utf8")) as T;
      if (idOf(value) === id) return value;
    } catch {
      // missing or unreadable; try the next name
    }
  }
  return null;
}

/** Deletes every file that belongs to `id`. Returns whether one existed. */
export async function removeOwnedJson<T>(
  dir: string,
  id: string,
  suffix: string,
  idOf: (value: T) => string | undefined,
): Promise<boolean> {
  let removed = false;
  for (const name of [fileKey(id), ...legacyFileKeys(id)]) {
    const path = join(dir, `${name}${suffix}`);
    try {
      if (idOf(JSON.parse(await readFile(path, "utf8")) as T) !== id) continue;
      await rm(path);
      removed = true;
    } catch {
      // not there
    }
  }
  return removed;
}
