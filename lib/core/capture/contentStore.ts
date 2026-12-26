/**
 * Content-addressed blob store for payloads above the inline limit.
 *
 * Identical content is stored once, under its SHA-256 hash. The store follows
 * the run store: PostgreSQL when DATABASE_URL is set, files otherwise. A blob
 * is written with the run that names it, and goes when the last such run goes.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { ensureSchema } from "@/lib/db/migrate";
import { readStored, removeStored, storeRoot, transactionScope, withStoreTransaction, writeStored } from "@/lib/storage/storeTransaction";
import { computeSha256 } from "./hashing";
import type { ContentBlob, ContentStore, ContentStorePutResult, ContentStoreStats } from "./types";

const hashOf = (hashOrRef: string) => (hashOrRef.startsWith("blob:") ? hashOrRef.slice(5) : hashOrRef);

/** Every blob hash that a serialized record names. */
export function contentHashesIn(serialized: string): string[] {
  return [...new Set(Array.from(serialized.matchAll(/blob:(sha256:[0-9a-f]{64})/g), (m) => m[1]!))];
}

// ── In-Memory Content Store ─────────────────────────────────────────────────

export class InMemoryContentStore implements ContentStore {
  private readonly blobs = new Map<string, ContentBlob>();
  private dedupeSavingsBytes = 0;

  async put(content: string, mimeType = "application/json"): Promise<ContentStorePutResult> {
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const hash = computeSha256(content);
    const isNew = !this.blobs.has(hash);
    if (isNew) this.blobs.set(hash, { hash, content, sizeBytes, mimeType, createdAt: new Date().toISOString() });
    else this.dedupeSavingsBytes += sizeBytes;
    return { hash, sizeBytes, isNew, contentRef: `blob:${hash}` };
  }

  async get(hashOrRef: string): Promise<string | null> {
    return this.blobs.get(hashOf(hashOrRef))?.content ?? null;
  }

  async has(hashOrRef: string): Promise<boolean> {
    return this.blobs.has(hashOf(hashOrRef));
  }

  async getStats(): Promise<ContentStoreStats> {
    const totalBytes = [...this.blobs.values()].reduce((sum, blob) => sum + blob.sizeBytes, 0);
    return { blobCount: this.blobs.size, totalBytes, dedupeSavingsBytes: this.dedupeSavingsBytes };
  }

  clear(): void {
    this.blobs.clear();
    this.dedupeSavingsBytes = 0;
  }
}

// ── File Content Store ──────────────────────────────────────────────────────

export class FileContentStore implements ContentStore {
  private readonly baseDir: string;
  private dedupeSavingsBytes = 0;

  constructor(baseDir?: string) {
    this.baseDir = join(baseDir ?? storeRoot(), "blobs");
  }

  path(hash: string): string {
    return join(this.baseDir, `${hash.replace(/[^a-z0-9_-]/gi, "_")}.json`);
  }

  async put(content: string, mimeType = "application/json"): Promise<ContentStorePutResult> {
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const hash = computeSha256(content);
    const isNew = !(await this.has(hash));
    if (isNew) {
      const blob: ContentBlob = { hash, content, sizeBytes, mimeType, createdAt: new Date().toISOString() };
      await writeStored(this.path(hash), JSON.stringify(blob, null, 2));
    } else {
      this.dedupeSavingsBytes += sizeBytes;
    }
    return { hash, sizeBytes, isNew, contentRef: `blob:${hash}` };
  }

  /** Null for a missing blob, and for one whose content no longer matches its name. */
  async get(hashOrRef: string): Promise<string | null> {
    const hash = hashOf(hashOrRef);
    try {
      const { content } = JSON.parse(await readStored(this.path(hash))) as ContentBlob;
      return computeSha256(content) === hash ? content : null;
    } catch {
      return null;
    }
  }

  async has(hashOrRef: string): Promise<boolean> {
    return (await this.get(hashOrRef)) !== null;
  }

  async delete(hash: string): Promise<void> {
    await removeStored(this.path(hash));
  }

  /** Hashes of the stored blobs, by file name. */
  async list(): Promise<string[]> {
    const names = await readdir(this.baseDir).catch(() => [] as string[]);
    return names.filter((name) => /^sha256_[0-9a-f]{64}\.json$/.test(name)).map((name) => name.slice(0, -5).replace("_", ":"));
  }

  async getStats(): Promise<ContentStoreStats> {
    const names = await readdir(this.baseDir).catch(() => [] as string[]);
    const sizes = await Promise.all(names.filter((n) => n.endsWith(".json")).map(async (name) =>
      (JSON.parse(await readFile(join(this.baseDir, name), "utf8")) as ContentBlob).sizeBytes));
    return { blobCount: sizes.length, totalBytes: sizes.reduce((a, b) => a + b, 0), dedupeSavingsBytes: this.dedupeSavingsBytes };
  }
}

// ── PostgreSQL Content Store ────────────────────────────────────────────────

/** Reads fall back to files: releases before Sprint 26 kept blobs only there. */
class PgContentStore implements ContentStore {
  async put(content: string, mimeType = "application/json"): Promise<ContentStorePutResult> {
    await ensureSchema();
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const hash = computeSha256(content);
    // A damaged row is repaired: this is the content that its name promises.
    const rows = await getDb()`
      INSERT INTO ap_content_blobs (hash, content, size_bytes, mime_type)
      VALUES (${hash}, ${content}, ${sizeBytes}, ${mimeType})
      ON CONFLICT (hash) DO UPDATE SET content = EXCLUDED.content, size_bytes = EXCLUDED.size_bytes
        WHERE ap_content_blobs.content <> EXCLUDED.content
      RETURNING hash
    `;
    return { hash, sizeBytes, isNew: rows.length > 0, contentRef: `blob:${hash}` };
  }

  async get(hashOrRef: string): Promise<string | null> {
    await ensureSchema();
    const hash = hashOf(hashOrRef);
    const [row] = await getDb()`SELECT content FROM ap_content_blobs WHERE hash = ${hash}`;
    if (!row) return new FileContentStore().get(hash);
    const content = String(row["content"]);
    return computeSha256(content) === hash ? content : null;
  }

  async has(hashOrRef: string): Promise<boolean> {
    return (await this.get(hashOrRef)) !== null;
  }

  async getStats(): Promise<ContentStoreStats> {
    await ensureSchema();
    const [row] = await getDb()`SELECT COUNT(*)::int AS n, COALESCE(SUM(size_bytes), 0)::float8 AS bytes FROM ap_content_blobs`;
    return { blobCount: Number(row!["n"]), totalBytes: Number(row!["bytes"]), dedupeSavingsBytes: 0 };
  }
}

// ── Writing with a run, deleting with the last run ──────────────────────────

/** Excludes a deletion that decides whether a payload is still in use. Taken last, after any run's lock. */
export const CONTENT_KEY = "content";
const PENDING = "content.pending";
type Pending = Map<string, { content: string; mimeType: string }>;

/**
 * Inside a store transaction a payload waits here until a stored run names it.
 * What belongs to a rejected record is therefore never written.
 */
class PendingContentStore implements ContentStore {
  constructor(private readonly pending: Pending, private readonly store: ContentStore) {}

  async put(content: string, mimeType = "application/json"): Promise<ContentStorePutResult> {
    const hash = computeSha256(content);
    const isNew = !this.pending.has(hash);
    this.pending.set(hash, { content, mimeType });
    return { hash, sizeBytes: Buffer.byteLength(content, "utf8"), isNew, contentRef: `blob:${hash}` };
  }

  async get(hashOrRef: string): Promise<string | null> {
    return this.pending.get(hashOf(hashOrRef))?.content ?? this.store.get(hashOrRef);
  }

  async has(hashOrRef: string): Promise<boolean> {
    return (await this.get(hashOrRef)) !== null;
  }

  getStats(): Promise<ContentStoreStats> {
    return this.store.getStats();
  }
}

/** Writes the waiting payloads that this record names. Part of the current store transaction. */
export async function storeNamedContent(serialized: string): Promise<void> {
  const pending = transactionScope()?.get(PENDING) as Pending | undefined;
  if (!pending) return;
  const named = contentHashesIn(serialized).filter((hash) => pending.has(hash));
  if (named.length === 0) return;
  await withStoreTransaction([CONTENT_KEY], async () => {
    for (const hash of named) {
      const { content, mimeType } = pending.get(hash)!;
      await activeStore().put(content, mimeType);
      pending.delete(hash);
    }
  });
}

/** Deletes those of these payloads that no stored run names any more. Part of the current store transaction. */
export async function releaseContent(hashes: string[]): Promise<string[]> {
  if (hashes.length === 0) return [];
  return withStoreTransaction([CONTENT_KEY], async () => {
    const used = hasDatabaseUrl() ? await namedInDatabase(hashes) : await namedInFiles();
    const free = hashes.filter((hash) => !used.has(hash));
    if (hasDatabaseUrl() && free.length > 0) await getDb()`DELETE FROM ap_content_blobs WHERE hash = ANY(${free}::text[])`;
    for (const hash of free) await new FileContentStore().delete(hash);
    return free;
  });
}

export async function namedInDatabase(hashes: string[]): Promise<Set<string>> {
  const rows = await getDb()`
    SELECT h.hash FROM unnest(${hashes}::text[]) AS h(hash)
    WHERE EXISTS (SELECT 1 FROM ap_canonical_runs c WHERE strpos(c.artifact_data::text, h.hash) > 0)
       OR EXISTS (SELECT 1 FROM ap_quarantined_records q WHERE strpos(q.data, h.hash) > 0)
  `;
  return new Set(rows.map((row) => String(row["hash"])));
}

/** Every payload that a stored run names, damaged and quarantined runs included. */
export async function namedInFiles(): Promise<Set<string>> {
  const used = new Set<string>();
  for (const dir of [join(storeRoot(), "runs"), join(storeRoot(), "quarantine")]) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.includes(".canonical.json")) continue;
      // Deleted meanwhile, or by this transaction, is fine; any other failure must not free a payload.
      const text = await readStored(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      for (const hash of contentHashesIn(text)) used.add(hash);
    }
  }
  return used;
}

// ── Active store ────────────────────────────────────────────────────────────

let override: ContentStore | null = null;
let testStore: ContentStore | null = null;

function activeStore(): ContentStore {
  if (override) return override;
  if (hasDatabaseUrl()) return new PgContentStore();
  if (process.env.NODE_ENV === "test" && !process.env.FORCE_FILE_STORE) return (testStore ??= new InMemoryContentStore());
  return new FileContentStore();
}

export function getContentStore(): ContentStore {
  const scope = transactionScope();
  if (!scope) return activeStore();
  if (!scope.has(PENDING)) scope.set(PENDING, new Map());
  return new PendingContentStore(scope.get(PENDING) as Pending, activeStore());
}

export function setContentStore(store: ContentStore): void {
  override = store;
}

export function _resetContentStore(): void {
  override = null;
  testStore = null;
}
