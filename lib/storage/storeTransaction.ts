/**
 * One change to stored evidence, whole or not at all, on both backends.
 *
 * `withStoreTransaction(keys, fn)` serializes on `keys` and makes every write
 * that `fn` does through the stores one unit. When it resolves, the change is
 * durable; an endpoint may acknowledge it. When it rejects before the commit,
 * nothing was stored.
 *
 * PostgreSQL: one database transaction. `getDb()` returns it inside `fn`, so
 * all store code takes part, and advisory locks serialize across servers.
 *
 * Files: writes are collected, then written to one journal file, which is the
 * commit, and then applied. A process that dies while applying leaves the
 * journal; the next reader or writer finishes it. This is a redo log for one
 * store directory. It does not make files a database: a reader that opens the
 * files itself can see an unfinished change.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { getReeprovEnv } from "@/lib/config/env";
import { currentTransaction, getDb, hasDatabaseUrl, leaveTransaction, runInTransaction } from "@/lib/db/client";
import { ensureSchema } from "@/lib/db/migrate";
import { getReeprovHome } from "./dataPath";
import { faultPoint } from "./faultPoint";
import { acquireLock, heldLocks, leaveLocks, runHolding, RunLockTimeoutError, syncDirectory, writeFileAtomic } from "./runLock";

/** Directory that holds every file-backed store. */
export function storeRoot(): string {
  return getReeprovEnv("REEPROV_STORE_DIR") ?? getReeprovEnv("REEPROV_HOME") ?? getReeprovHome();
}

type IndexEntry = Record<string, unknown>;
interface IndexChange { path: string; idField: string; id: string; entry: IndexEntry | null }

interface Staged {
  open: boolean;
  writes: Map<string, string | null>;
  indexes: Map<string, IndexChange>;
  releases: Array<() => Promise<void>>;
  /** Values that belong to this transaction, such as payloads not yet named by a record. */
  scope: Map<string, unknown>;
}

interface Journal {
  version: 1;
  keys: string[];
  writes: Array<[path: string, content: string | null]>;
  indexes: IndexChange[];
}

/** The journal's file name lists its keys, and file names are limited. One with more keys concerns every reader. */
const MAX_NAMED_KEYS = 12;
const MANY = "many-";
const RECOVERY_TIMEOUT_MS = 15_000;

const staging = new AsyncLocalStorage<Staged>();
const lockDir = () => join(storeRoot(), ".locks");
const journalDir = () => join(storeRoot(), ".journal");
const shortHash = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 16);

function activeStage(): Staged | undefined {
  const staged = staging.getStore();
  if (staged && !staged.open) throw new Error("STORE_TRANSACTION_CLOSED: a write arrived after its transaction ended.");
  return staged;
}

export const inStoreTransaction = (): boolean => staging.getStore() !== undefined;

/** Per-transaction scratch space; undefined outside a transaction. */
export const transactionScope = (): Map<string, unknown> | undefined => activeStage()?.scope;

/** Runs work that must not take part in the surrounding transaction. */
export const outsideTransaction = <T>(fn: () => T): T => staging.exit(() => leaveLocks(() => leaveTransaction(fn)));

// ── File access that takes part in a transaction ────────────────────────────

/** Reads a stored file as the current transaction sees it. Missing files reject with ENOENT. */
export async function readStored(path: string): Promise<string> {
  const staged = activeStage();
  if (staged?.writes.has(path)) {
    const content = staged.writes.get(path);
    if (content === null || content === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
    return content;
  }
  return readFile(path, "utf8");
}

export async function writeStored(path: string, content: string): Promise<void> {
  const staged = activeStage();
  if (staged) staged.writes.set(path, content);
  else await writeFileAtomic(path, content);
}

export async function removeStored(path: string): Promise<void> {
  const staged = activeStage();
  if (staged) staged.writes.set(path, null);
  else await rm(path, { force: true });
}

// ── Derived index files ─────────────────────────────────────────────────────

/** A list file derived from the records next to it, newest first. A lost or damaged one is rebuilt from them. */
export function indexFile<T extends object>(spec: { path: () => string; idField: keyof T & string; rebuild: () => Promise<T[]> }) {
  rebuilders.set(spec.idField, () => spec.rebuild() as Promise<IndexEntry[]>);
  const change = async (id: string, entry: T | null) => {
    const item: IndexChange = { path: spec.path(), idField: spec.idField, id, entry: entry as IndexEntry | null };
    const staged = activeStage();
    if (staged) staged.indexes.set(`${item.path}\n${id}`, item);
    else await applyIndexChanges([item]);
  };
  return {
    async read(): Promise<T[]> {
      await settleStore();
      return (await parseIndex(spec.path())) as T[] | null ?? spec.rebuild();
    },
    put: (entry: T) => change(String(entry[spec.idField]), entry),
    remove: (id: string) => change(id, null),
  };
}

const rebuilders = new Map<string, () => Promise<IndexEntry[]>>();

async function parseIndex(path: string): Promise<IndexEntry[] | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed as IndexEntry[] : null;
  } catch {
    return null;
  }
}

async function applyIndexChanges(changes: IndexChange[]): Promise<void> {
  for (const path of new Set(changes.map((c) => c.path))) {
    const own = changes.filter((c) => c.path === path);
    const { idField } = own[0]!;
    const release = await acquireLock(lockDir(), `index:${shortHash(path)}`);
    try {
      const entries = (await parseIndex(path)) ?? (await rebuilders.get(idField)?.());
      if (!entries) {
        await rm(path, { force: true }); // its own store rebuilds it on the next read
        continue;
      }
      const ids = new Set(own.map((c) => c.id));
      const fresh = own.flatMap((c) => (c.entry ? [c.entry] : []));
      await writeFileAtomic(path, JSON.stringify([...fresh.reverse(), ...entries.filter((e) => !ids.has(String(e[idField])))], null, 2));
    } finally {
      await release();
    }
  }
}

// ── Journal ─────────────────────────────────────────────────────────────────

async function pendingJournals(keys?: string[]): Promise<string[]> {
  const names = await readdir(journalDir()).catch(() => [] as string[]);
  const wanted = keys?.map(shortHash);
  return names.filter((name) => name.endsWith(".json") && (!wanted || name.startsWith(MANY) || wanted.some((hash) => name.includes(hash))));
}

async function applyJournal(name: string, journal: Journal): Promise<void> {
  const root = storeRoot();
  const directories = new Set<string>();
  let first = true;
  for (const [path, content] of journal.writes) {
    const target = resolve(root, path);
    if (content === null) await rm(target, { force: true });
    else await writeFileAtomic(target, content);
    directories.add(dirname(target));
    if (first) faultPoint("journal.applying");
    first = false;
  }
  await applyIndexChanges(journal.indexes.map((c) => ({ ...c, path: resolve(root, c.path) })));
  for (const directory of directories) await syncDirectory(directory);
  await rm(join(journalDir(), name), { force: true });
}

/** Finishes a change that a killed process had committed but not applied. */
async function recoverJournal(name: string, mine?: ReadonlySet<string>): Promise<void> {
  const path = join(journalDir(), name);
  const read = () => readFile(path, "utf8").catch(() => null);
  const text = await read();
  if (text === null) return;
  let journal: Journal;
  try {
    journal = JSON.parse(text) as Journal;
    if (journal.version !== 1) throw new Error("unknown version");
  } catch {
    await rename(path, `${path}.unreadable`).catch(() => undefined);
    console.error(`[storage] The journal ${name} cannot be read. It was kept as ${name}.unreadable; run "reeprov storage verify".`);
    return;
  }
  // Its writer may be alive and about to finish. Holding some of its locks while
  // waiting for the others could block that writer, so this takes all or none.
  const needed = journal.keys.filter((key) => !mine?.has(key));
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  for (;;) {
    const releases = await tryAcquireAll(needed);
    if (releases) {
      try {
        if (await read() !== text) return; // finished meanwhile
        faultPoint("journal.recovering");
        await applyJournal(name, journal);
        return;
      } finally {
        await releaseAll(releases);
      }
    }
    if (await read() !== text) return;
    if (Date.now() > deadline) throw new Error(`The unfinished change ${name} could not be completed: another process holds its locks.`);
    await new Promise((resolve) => setTimeout(resolve, 2 + Math.random() * 8));
  }
}

async function tryAcquireAll(keys: string[]): Promise<Array<() => Promise<void>> | null> {
  try {
    return await acquireAll(keys, 1);
  } catch (error) {
    if (error instanceof RunLockTimeoutError) return null;
    throw error;
  }
}

/**
 * Finishes every committed change that is still pending. Readers call this
 * first, so they see a change whole; it costs one directory listing.
 */
export async function settleStore(): Promise<void> {
  if (hasDatabaseUrl() || inStoreTransaction() || (heldLocks()?.size ?? 0) > 0) return;
  for (const name of await pendingJournals()) await recoverJournal(name);
}

async function acquireAll(keys: string[], timeoutMs?: number): Promise<Array<() => Promise<void>>> {
  const releases: Array<() => Promise<void>> = [];
  try {
    for (const key of [...new Set(keys)].sort()) releases.push(await acquireLock(lockDir(), key, timeoutMs));
    return releases;
  } catch (error) {
    await releaseAll(releases);
    throw error;
  }
}

async function releaseAll(releases: Array<() => Promise<void>>): Promise<void> {
  for (const release of releases.reverse()) await release();
}

// ── Transactions ────────────────────────────────────────────────────────────

const newStage = (releases: Staged["releases"] = []): Staged =>
  ({ open: true, writes: new Map(), indexes: new Map(), releases, scope: new Map() });

async function fileTransaction<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
  const outer = activeStage();
  const held = heldLocks();
  if (outer && held) {
    // A nested change joins the outer one and keeps its locks until that commits.
    for (const key of [...keys].sort()) {
      if (held.has(key)) continue;
      outer.releases.push(await acquireLock(lockDir(), key));
      held.add(key);
      // Whoever left a change to this key unfinished had held the lock, so it is dead.
      for (const name of await pendingJournals([key])) await recoverJournal(name, held);
    }
    return fn();
  }

  let releases: Staged["releases"];
  for (;;) {
    for (const name of await pendingJournals(keys)) await recoverJournal(name);
    releases = await acquireAll(keys);
    if ((await pendingJournals(keys)).length === 0) break;
    await releaseAll(releases); // a writer died between the two looks
  }
  const staged = newStage(releases);
  const holding = new Set(keys);
  try {
    const value = await runHolding(holding, () => staging.run(staged, fn));
    staged.open = false;
    if (staged.writes.size > 0 || staged.indexes.size > 0) {
      const root = storeRoot();
      const locked = [...holding].sort();
      const journal: Journal = {
        version: 1,
        keys: locked,
        writes: [...staged.writes].map(([path, content]) => [relative(root, path), content]),
        indexes: [...staged.indexes.values()].map((c) => ({ ...c, path: relative(root, c.path) })),
      };
      const name = locked.length > MAX_NAMED_KEYS ? `${MANY}${shortHash(locked.join("\n"))}.json` : `${locked.map(shortHash).join("-")}.json`;
      faultPoint("tx.before_commit");
      await writeFileAtomic(join(journalDir(), name), JSON.stringify(journal));
      await syncDirectory(journalDir());
      faultPoint("tx.after_commit");
      await applyJournal(name, journal);
    }
    return value;
  } finally {
    staged.open = false;
    await releaseAll(releases);
  }
}

async function databaseTransaction<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
  await ensureSchema();
  const lock = async () => {
    for (const key of [...new Set(keys)].sort()) await getDb()`SELECT pg_advisory_xact_lock(hashtext(${`reeprov:${key}`}))`;
  };
  if (currentTransaction()) {
    await lock();
    return fn();
  }
  const staged = newStage();
  try {
    const value = await runInTransaction(() => staging.run(staged, async () => {
      await lock();
      const result = await fn();
      if ([...staged.writes.values()].some((content) => content !== null)) throw new Error("A database transaction cannot write store files.");
      faultPoint("tx.before_commit");
      return { result };
    }));
    faultPoint("tx.after_commit");
    // Local copies of an earlier release. If this is interrupted, `reeprov storage gc` finds them.
    for (const path of staged.writes.keys()) await rm(path, { force: true }).catch(() => undefined);
    return value.result;
  } finally {
    staged.open = false;
  }
}

/** See the module comment. Keys name what is being changed: `run:<id>`, `project:<id>`. */
export function withStoreTransaction<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
  return hasDatabaseUrl() ? databaseTransaction(keys, fn) : fileTransaction(keys, fn);
}

export const withRunTransaction = <T>(runId: string, fn: () => Promise<T>): Promise<T> => withStoreTransaction([`run:${runId}`], fn);
