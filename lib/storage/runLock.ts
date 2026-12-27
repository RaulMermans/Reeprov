/**
 * Exclusive locks and atomic writes for file-backed stores.
 *
 * Two layers are combined:
 * - an in-process queue per key, so concurrent requests of one Node process
 *   never interleave;
 * - an exclusive lock file (`open(..., "wx")`), so separate processes that
 *   share a store directory (Next workers, CLI and Studio) also serialize.
 *
 * The lock is re-entrant within one async call chain. A lock left by a process
 * that was killed is taken over at once when that process is known to be gone,
 * and after STALE_LOCK_MS otherwise.
 *
 * Changes to several files belong in `withStoreTransaction`, which holds these
 * locks. PostgreSQL does not use this module.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

const LOCK_TIMEOUT_MS = 15_000;
const STALE_LOCK_MS = 30_000;

export class RunLockTimeoutError extends Error {
  constructor(public readonly key: string) {
    super(`RUN_LOCK_TIMEOUT: could not acquire write lock for "${key}" within ${LOCK_TIMEOUT_MS} ms.`);
    this.name = "RunLockTimeoutError";
  }
}

const heldKeys = new AsyncLocalStorage<Set<string>>();
const chains = new Map<string, Promise<unknown>>();

// A bundler may load this module more than once per process; the token must not differ.
const TOKEN = Symbol.for("reeprov.lockToken");
const processToken = ((globalThis as { [TOKEN]?: string })[TOKEN] ??= randomUUID());

/** Readable, and distinct for keys that differ only in case or in characters a file name cannot hold. */
function lockName(key: string): string {
  return `${key.replace(/[^a-z0-9_.-]/gi, "_").slice(0, 60)}-${createHash("sha256").update(key).digest("hex").slice(0, 16)}.lock`;
}

/** Whether the process that wrote this lock is certainly gone. */
function ownerIsGone(content: string): boolean {
  const [pid, host, token] = content.trim().split(" ");
  if (host !== hostname() || !token) return false;
  // A restarted container gives the new server the pid of the one that died.
  if (Number(pid) === process.pid) return token !== processToken;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Removes an abandoned lock. Only one process at a time may, or a second could remove the first one's new lock. */
async function breakStaleLock(path: string): Promise<boolean> {
  const breaker = `${path}.break`;
  try {
    await (await open(breaker, "wx")).close();
  } catch {
    const age = await stat(breaker).then((s) => Date.now() - s.mtimeMs, () => 0);
    if (age > STALE_LOCK_MS) await rm(breaker, { force: true });
    return false;
  }
  try {
    const [content, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    const age = Date.now() - info.mtimeMs;
    // An empty lock is one whose owner is between creating and signing it.
    if (content === "" ? age < 1_000 : !ownerIsGone(content) && age < STALE_LOCK_MS) return false;
    await rm(path, { force: true });
    return true;
  } catch {
    return true; // released meanwhile
  } finally {
    await rm(breaker, { force: true });
  }
}

async function acquireFileLock(lockDir: string, key: string, deadline: number): Promise<() => Promise<void>> {
  await mkdir(lockDir, { recursive: true });
  const path = join(lockDir, lockName(key));
  let delay = 5;
  for (;;) {
    try {
      const handle = await open(path, "wx");
      await handle.writeFile(`${process.pid} ${hostname()} ${processToken} ${new Date().toISOString()}\n`);
      await handle.close();
      return () => rm(path, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const holder = await readFile(path, "utf8").catch(() => null);
      if (holder === null) continue; // released between open and read
      const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => 0);
      if ((ownerIsGone(holder) || age > STALE_LOCK_MS || (holder === "" && age > 1_000)) && (await breakStaleLock(path))) continue;
      if (Date.now() > deadline) throw new RunLockTimeoutError(key);
      await new Promise((r) => setTimeout(r, delay + Math.random() * delay));
      delay = Math.min(delay * 2, 50);
    }
  }
}

/** Waits for this process's own queue, but no longer than for another process. */
async function settledBefore(previous: Promise<unknown>, deadline: number, key: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RunLockTimeoutError(key)), Math.max(0, deadline - Date.now()));
  });
  try {
    await Promise.race([previous.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Takes the lock for `key` and returns its release. Not re-entrant: use `withRunLock` or a store transaction. */
export async function acquireLock(lockDir: string, key: string, timeoutMs = LOCK_TIMEOUT_MS): Promise<() => Promise<void>> {
  const previous = chains.get(key) ?? Promise.resolve();
  let releaseChain!: () => void;
  const current = new Promise<void>((r) => (releaseChain = r));
  const tail = previous.then(() => current);
  chains.set(key, tail);
  const leave = () => {
    releaseChain();
    if (chains.get(key) === tail) chains.delete(key);
  };
  try {
    const deadline = Date.now() + timeoutMs;
    await settledBefore(previous, deadline, key);
    const releaseFile = await acquireFileLock(lockDir, key, deadline);
    return async () => {
      try {
        await releaseFile();
      } finally {
        leave();
      }
    };
  } catch (error) {
    leave();
    throw error;
  }
}

/** Keys that this call chain holds. A transaction adds to the set while it runs. */
export const heldLocks = (): Set<string> | undefined => heldKeys.getStore();
export const leaveLocks = <T>(fn: () => T): T => heldKeys.exit(fn);
export const runHolding = <T>(held: Set<string>, fn: () => Promise<T>): Promise<T> => heldKeys.run(held, fn);

/**
 * Runs `fn` while holding the exclusive write lock for `key`.
 * `lockDir` must be shared by every process writing the same store.
 */
export async function withRunLock<T>(lockDir: string, key: string, fn: () => Promise<T>): Promise<T> {
  const held = heldKeys.getStore();
  if (held?.has(key)) return fn();
  const release = await acquireLock(lockDir, key);
  try {
    return await heldKeys.run(new Set([...(held ?? []), key]), fn);
  } finally {
    await release();
  }
}

/** Makes a rename or removal in `dir` survive a power failure, where the platform allows it. */
export async function syncDirectory(dir: string): Promise<void> {
  try {
    const handle = await open(dir, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Windows cannot open a directory
  }
}

/** Writes a file atomically: readers see the old or new content, never a partial write. The content is on disk when it returns. */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const handle = await open(tmp, "w");
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
