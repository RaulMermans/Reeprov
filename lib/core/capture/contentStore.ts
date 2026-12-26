/**
 * Content-addressed blob store for payloads above the inline limit.
 *
 * Identical content is stored once, under its SHA-256 hash. The store follows
 * the run store: PostgreSQL when DATABASE_URL is set, files otherwise. A blob
 * is written with the run that names it, and goes when the last such run goes.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type postgres from "postgres";
import { getReeprovEnv } from "@/lib/config/env";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { ensureSchema } from "@/lib/db/migrate";
import { getReeprovHome } from "@/lib/storage/dataPath";
import { withRunLock, writeFileAtomic } from "@/lib/storage/runLock";
import { computeSha256 } from "./hashing";
import type { ContentBlob, ContentStore, ContentStorePutResult, ContentStoreStats } from "./types";

type SqlHandle = postgres.Sql | postgres.TransactionSql;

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

const storeRoot = () => getReeprovEnv("REEPROV_STORE_DIR") ?? getReeprovEnv("REEPROV_HOME") ?? getReeprovHome();

export class FileContentStore implements ContentStore {
  private readonly baseDir: string;
  private dedupeSavingsBytes = 0;

  constructor(baseDir?: string) {
    this.baseDir = join(baseDir ?? storeRoot(), "blobs");
  }

  private path(hash: string): string {
    return join(this.baseDir, `${hash.replace(/[^a-z0-9_-]/gi, "_")}.json`);
  }

  async put(content: string, mimeType = "application/json"): Promise<ContentStorePutResult> {
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const hash = computeSha256(content);
    writes.getStore()?.files.set(hash, () => this.put(content, mimeType));
    const isNew = !(await this.has(hash));
    if (isNew) {
      const blob: ContentBlob = { hash, content, sizeBytes, mimeType, createdAt: new Date().toISOString() };
      await writeFileAtomic(this.path(hash), JSON.stringify(blob, null, 2));
    } else {
      this.dedupeSavingsBytes += sizeBytes;
    }
    return { hash, sizeBytes, isNew, contentRef: `blob:${hash}` };
  }

  /** Null for a missing blob, and for one whose content no longer matches its name. */
  async get(hashOrRef: string): Promise<string | null> {
    const hash = hashOf(hashOrRef);
    try {
      const { content } = JSON.parse(await readFile(this.path(hash), "utf8")) as ContentBlob;
      return computeSha256(content) === hash ? content : null;
    } catch {
      return null;
    }
  }

  async has(hashOrRef: string): Promise<boolean> {
    return (await this.get(hashOrRef)) !== null;
  }

  async delete(hash: string): Promise<void> {
    await rm(this.path(hash), { force: true });
  }

  async getStats(): Promise<ContentStoreStats> {
    const names = await readdir(this.baseDir).catch(() => [] as string[]);
    const sizes = await Promise.all(names.filter((n) => n.endsWith(".json")).map(async (name) =>
      (JSON.parse(await readFile(join(this.baseDir, name), "utf8")) as ContentBlob).sizeBytes));
    return { blobCount: sizes.length, totalBytes: sizes.reduce((a, b) => a + b, 0), dedupeSavingsBytes: this.dedupeSavingsBytes };
  }
}

// ── PostgreSQL Content Store ────────────────────────────────────────────────

const CONTENT_LOCK = "reeprov:content";

/** Reads fall back to files: releases before Sprint 26 kept blobs only there. */
class PgContentStore implements ContentStore {
  async put(content: string, mimeType = "application/json"): Promise<ContentStorePutResult> {
    await ensureSchema();
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const hash = computeSha256(content);
    const tx = writes.getStore()?.tx;
    // Shared with other writers, excludes a deletion until the run is committed.
    if (tx) await tx`SELECT pg_advisory_xact_lock_shared(hashtext(${CONTENT_LOCK}))`;
    const rows = await (tx ?? getDb())`
      INSERT INTO ap_content_blobs (hash, content, size_bytes, mime_type)
      VALUES (${hash}, ${content}, ${sizeBytes}, ${mimeType})
      ON CONFLICT (hash) DO NOTHING
      RETURNING hash
    `;
    return { hash, sizeBytes, isNew: rows.length > 0, contentRef: `blob:${hash}` };
  }

  async get(hashOrRef: string): Promise<string | null> {
    await ensureSchema();
    const hash = hashOf(hashOrRef);
    const rows = await (writes.getStore()?.tx ?? getDb())`SELECT content FROM ap_content_blobs WHERE hash = ${hash}`;
    return rows.length > 0 ? String(rows[0]!["content"]) : new FileContentStore().get(hash);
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

const writes = new AsyncLocalStorage<{ tx?: SqlHandle; files: Map<string, () => Promise<unknown>> }>();

const withContentLock = <T>(fn: () => Promise<T>) => withRunLock(join(storeRoot(), "runs", ".locks"), "content", fn);

/**
 * Runs `fn`, which stores blobs and then the run that names them. With a
 * transaction both commit together. With files, a blob that a concurrent
 * deletion removed before the run was visible is written again.
 */
export async function withContentWrites<T>(tx: SqlHandle | undefined, fn: () => Promise<T>): Promise<T> {
  const files = new Map<string, () => Promise<unknown>>();
  const value = await writes.run({ tx, files }, fn);
  if (files.size > 0) {
    await withContentLock(async () => {
      for (const write of [...files.values()]) await write();
    });
  }
  return value;
}

/** Deletes those of a deleted run's blobs that no stored run still names. */
export async function releaseFileContent(hashes: string[]): Promise<void> {
  if (hashes.length === 0) return;
  await withContentLock(async () => {
    const free = new Set(hashes);
    const dir = join(storeRoot(), "runs");
    for (const name of await readdir(dir)) {
      if (!name.endsWith(".canonical.json")) continue;
      // Deleted meanwhile is fine; any other failure must not free a blob.
      const text = await readFile(join(dir, name), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      for (const hash of contentHashesIn(text)) free.delete(hash);
    }
    await deleteFileContent([...free]);
  });
}

export async function deleteFileContent(hashes: string[]): Promise<void> {
  const store = new FileContentStore();
  await Promise.all(hashes.map((hash) => store.delete(hash)));
}

/** The same in PostgreSQL, inside the transaction that deleted the run. Returns what it deleted. */
export async function releaseDbContent(tx: SqlHandle, hashes: string[]): Promise<string[]> {
  if (hashes.length === 0) return [];
  await tx`SELECT pg_advisory_xact_lock(hashtext(${CONTENT_LOCK}))`;
  const used = await tx`
    SELECT h.hash FROM unnest(${hashes}::text[]) AS h(hash)
    WHERE EXISTS (SELECT 1 FROM ap_canonical_runs c WHERE strpos(c.artifact_data::text, h.hash) > 0)
  `;
  const kept = new Set(used.map((row) => String(row["hash"])));
  const free = hashes.filter((hash) => !kept.has(hash));
  if (free.length > 0) await tx`DELETE FROM ap_content_blobs WHERE hash = ANY(${free}::text[])`;
  return free;
}

// ── Active store ────────────────────────────────────────────────────────────

let override: ContentStore | null = null;
let testStore: ContentStore | null = null;

export function getContentStore(): ContentStore {
  if (override) return override;
  if (hasDatabaseUrl()) return new PgContentStore();
  if (process.env.NODE_ENV === "test" && !process.env.FORCE_FILE_STORE) return (testStore ??= new InMemoryContentStore());
  return new FileContentStore();
}

export function setContentStore(store: ContentStore): void {
  override = store;
}

export function _resetContentStore(): void {
  override = null;
  testStore = null;
}
