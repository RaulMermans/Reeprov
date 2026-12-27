/**
 * A checksum inside each stored evidence record.
 *
 * It detects damage: a truncated file, a bad disk, a careless manual edit. It
 * is no protection against someone who can write to the store, who can also
 * write a new checksum. Records of earlier releases have none and are read as
 * they are; they get one the next time they are written.
 */

import { canonicalJsonStringify, computeSha256 } from "@/lib/core/capture/hashing";
import { EvidenceCorruptError } from "./fileKey";

const FIELD = "_integrity";

export function sealRecord(record: unknown): Record<string, unknown> {
  // What JSON drops must not be part of the checksum.
  const plain = JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
  delete plain[FIELD];
  return { ...plain, [FIELD]: computeSha256(canonicalJsonStringify(plain)) };
}

/** Whether a record carries a checksum. `openRecord` checks it. */
export function isSealed(stored: unknown): boolean {
  const value: unknown = typeof stored === "string" ? JSON.parse(stored) : stored;
  return typeof value === "object" && value !== null && FIELD in value;
}

/** Returns the record without its checksum, or throws when the two do not agree. */
export function openRecord(stored: unknown, what: string): Record<string, unknown> {
  let value = stored;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new EvidenceCorruptError(what, "it is not valid JSON");
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new EvidenceCorruptError(what, "it is not a record");
  const { [FIELD]: checksum, ...record } = value as Record<string, unknown>;
  if (checksum !== undefined && checksum !== computeSha256(canonicalJsonStringify(record))) {
    throw new EvidenceCorruptError(what, "its content does not match its checksum");
  }
  return record;
}
