/**
 * One implementation of dual-backend persistence for immutable or versioned
 * evidence records (evaluations, baselines, gates, comparisons, replays, ...).
 *
 * Guarantees, equal on both backends:
 * - a save that resolves is durable in the authoritative store, or commits
 *   with the surrounding store transaction; a save that cannot reach the store
 *   rejects, it never reports success;
 * - a read returns the authoritative record, or EvidenceCorruptError when the
 *   stored one is damaged.
 *
 * With DATABASE_URL set, PostgreSQL is authoritative and nothing is written to
 * files. Releases before Sprint 29 also kept a local copy, and before Sprint 19
 * that copy could be the only one. Such a file is still read when the database
 * has no row and does not know the record as deleted.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ZodType } from "zod";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { ensureSchema } from "@/lib/db/migrate";
import { EvidenceCorruptError, fileKey, readOwnedJson, removeOwnedJson, writeOwnedJson } from "./fileKey";
import { openRecord, sealRecord } from "./sealedRecord";
import { settleStore, storeRoot, withStoreTransaction } from "./storeTransaction";

export { storeRoot };
export type Db = ReturnType<typeof getDb>;
type Column = string | number | boolean | Date | null | undefined;
type Filter = Record<string, string | undefined>;

export interface CollectionSpec<T> {
  /** Path below the store root. */
  dir: string[];
  table: string;
  /** JSONB column that holds the whole record. */
  dataColumn: string;
  /** Key columns, in order. */
  key: string[];
  schema: ZodType<T>;
  /** Every other indexed column, key columns included. */
  columns: (record: T) => Record<string, Column>;
  /** File name stem; defaults to the single key column. */
  fileId?: (columns: Record<string, Column>) => string;
  suffix?: string;
  /** What the JSONB column holds, when it is not the whole record. */
  dbData?: (record: T) => unknown;
  /** Column used to sort lists, newest first. */
  orderBy: string;
}

export interface StoredFile { path: string; id?: string; problem?: string }

export interface AnyCollection {
  name: string;
  files: () => Promise<StoredFile[]>;
  rows: () => Promise<StoredFile[]>;
  /** Every readable record, by id. */
  records: () => Promise<Map<string, unknown>>;
  /** The record as this release reads it, with its id. Throws when it does not fit the schema. */
  parse: (value: unknown) => { id: string; record: unknown };
  /** Stores a record whose id is free. An existing one is never changed. */
  insertNew: (value: unknown) => Promise<"CREATED" | "SAME" | "TAKEN">;
  lockKey: (id: string) => string;
}

/** Every collection, for work on the whole store: verification, clean-up, export and import. */
export const collections: AnyCollection[] = [];

export function recordCollection<T>(spec: CollectionSpec<T>) {
  const suffix = spec.suffix ?? ".json";
  const name = spec.table.replace(/^ap_/, "");
  const dir = () => join(storeRoot(), ...spec.dir);
  const fileId = (columns: Record<string, Column>) => spec.fileId?.(columns) ?? String(columns[spec.key[0]!]);
  const idOf = (value: unknown) => {
    const parsed = spec.schema.safeParse(value);
    return parsed.success ? fileId(spec.columns(parsed.data)) : undefined;
  };
  const lockKey = (id: string) => `${spec.table}:${id}`;
  const matches = (record: T, filter: Filter) => {
    const columns = spec.columns(record);
    return Object.entries(filter).every(([column, value]) => value === undefined || columns[column] === value);
  };
  const open = (stored: unknown, id: string): T => {
    const parsed = spec.schema.safeParse(openRecord(stored, `The record ${id} in ${name}`));
    if (!parsed.success) throw new EvidenceCorruptError(`The record ${id} in ${name}`, "it does not have the expected structure");
    return parsed.data;
  };
  const deletedIds = async (): Promise<Set<string>> =>
    new Set((await getDb()`SELECT id FROM ap_deleted_records WHERE kind = ${spec.table}`).map((row) => String(row["id"])));

  async function eachFile(visit: (path: string, value: () => T) => void): Promise<void> {
    for (const file of await readdir(dir()).catch(() => [] as string[])) {
      if (!file.endsWith(suffix)) continue;
      const path = join(dir(), file);
      const text = await readFile(path, "utf8").catch(() => null); // deleted meanwhile
      if (text !== null) visit(path, () => open(text, file));
    }
  }

  async function fileRecords(): Promise<T[]> {
    const records = new Map<string, T>();
    await eachFile((path, value) => {
      try {
        const record = value();
        const id = fileId(spec.columns(record));
        // A record can also have an older copy under a name of an earlier release.
        if (!records.has(id) || path.endsWith(`${fileKey(id)}${suffix}`)) records.set(id, record);
      } catch {
        // One damaged record must not hide the others. `reeprov storage verify` names it.
      }
    });
    return [...records.values()];
  }

  const rowOf = (record: T) => ({
    ...Object.fromEntries(Object.entries(spec.columns(record)).map(([column, value]) => [column, value ?? null])),
    [spec.dataColumn]: getDb().json(sealRecord(spec.dbData?.(record) ?? record) as never),
  });

  const collection = {
    lockKey,

    /** Reads and saves records of this collection as one change, serialized on their ids. */
    change: <R>(ids: string[], fn: () => Promise<R>): Promise<R> => withStoreTransaction(ids.map(lockKey), fn),

    /** `guard` runs first in the write transaction and may refuse the write by throwing. */
    async save(record: T, guard?: (sql: Db) => Promise<void>): Promise<void> {
      const parsed = spec.schema.parse(record);
      const columns = spec.columns(parsed);
      const id = fileId(columns);
      await withStoreTransaction([lockKey(id)], async () => {
        if (!hasDatabaseUrl()) {
          await writeOwnedJson<unknown>(dir(), id, suffix, idOf, sealRecord(parsed));
          return;
        }
        const sql = getDb();
        await guard?.(sql);
        const values = rowOf(parsed);
        const updates = Object.keys(values).filter((column) => !spec.key.includes(column));
        await sql`
          INSERT INTO ${sql(spec.table)} ${sql(values)}
          ON CONFLICT (${sql(spec.key)}) DO UPDATE SET ${sql(values, updates)}
        `;
      });
    },

    async get(key: Record<string, string | number>): Promise<T | null> {
      const id = fileId(key);
      if (hasDatabaseUrl()) {
        await ensureSchema();
        const sql = getDb();
        const where = Object.entries(key).map(([column, value], i) => sql`${i ? sql`AND` : sql``} ${sql(column)} = ${value}`);
        const rows = await sql`SELECT ${sql(spec.dataColumn)} AS data FROM ${sql(spec.table)} WHERE ${where} LIMIT 1`;
        if (rows[0]) return open(rows[0]["data"], id);
        const [deleted] = await sql`SELECT 1 FROM ap_deleted_records WHERE kind = ${spec.table} AND id = ${id}`;
        if (deleted) return null;
      } else {
        await settleStore();
      }
      const value = await readOwnedJson<unknown>(dir(), id, suffix, idOf);
      return value === null ? null : open(value, id);
    },

    async list(filter: Filter = {}): Promise<T[]> {
      const stored: T[] = [];
      if (hasDatabaseUrl()) {
        await ensureSchema();
        const sql = getDb();
        const active = Object.entries(filter).filter(([, value]) => value !== undefined) as Array<[string, string]>;
        const where = active.length > 0 ? active.map(([column, value]) => sql`AND ${sql(column)} = ${value}`) : sql``;
        const rows = await sql`SELECT ${sql(spec.dataColumn)} AS data FROM ${sql(spec.table)} WHERE TRUE ${where}`;
        for (const row of rows) {
          try {
            stored.push(open(row["data"], "listed"));
          } catch {
            // as in fileRecords
          }
        }
      } else {
        await settleStore();
      }
      const local = await fileRecords();
      const seen = hasDatabaseUrl() && local.length > 0 ? await deletedIds() : new Set<string>();
      for (const record of stored) seen.add(fileId(spec.columns(record)));
      for (const record of local) {
        const id = fileId(spec.columns(record));
        if (seen.has(id) || !matches(record, filter)) continue;
        seen.add(id);
        stored.push(record);
      }
      const order = (record: T) => String(spec.columns(record)[spec.orderBy] ?? "");
      const id = (record: T) => fileId(spec.columns(record));
      // Records of one request can carry the same time. Their order must not depend on the store.
      return stored.sort((a, b) => order(b).localeCompare(order(a)) || (id(a) < id(b) ? 1 : -1));
    },

    async remove(key: Record<string, string | number>): Promise<void> {
      const id = fileId(key);
      await withStoreTransaction([lockKey(id)], async () => {
        if (hasDatabaseUrl()) {
          const sql = getDb();
          const where = Object.entries(key).map(([column, value], i) => sql`${i ? sql`AND` : sql``} ${sql(column)} = ${value}`);
          await sql`DELETE FROM ${sql(spec.table)} WHERE ${where}`;
          await rememberDeleted(sql, spec.table, id);
        }
        await removeOwnedJson<unknown>(dir(), id, suffix, idOf);
      });
    },

    /**
     * Like `removeWhere`, for records that never had local copies in database
     * mode: it leaves no note of the deletion.
     */
    async forget(which: (record: T) => boolean, filter: Filter = {}): Promise<number> {
      const records = (await collection.list(filter)).filter(which);
      for (const record of records) {
        const id = fileId(spec.columns(record));
        await withStoreTransaction([lockKey(id)], async () => {
          if (hasDatabaseUrl()) await getDb()`DELETE FROM ${getDb()(spec.table)} WHERE ${getDb()(spec.key[0]!)} = ${id}`;
          else await removeOwnedJson<unknown>(dir(), id, suffix, idOf);
        });
      }
      return records.length;
    },

    /** Removes every record that matches, and returns how many there were. */
    async removeWhere(filter: Filter, also: (record: T) => boolean = () => true): Promise<number> {
      const records = (await collection.list(filter)).filter(also);
      for (const record of records) {
        const columns = spec.columns(record);
        await collection.remove(Object.fromEntries(spec.key.map((column) => [column, columns[column] as string | number])));
      }
      return records.length;
    },
  };

  const same = (a: unknown, b: unknown) => sealRecord(a)["_integrity"] === sealRecord(b)["_integrity"];
  const keyOf = (record: T) => {
    const columns = spec.columns(record);
    return Object.fromEntries(spec.key.map((column) => [column, columns[column] as string | number]));
  };

  collections.push({
    name,
    lockKey,
    records: async () => new Map((await collection.list()).map((record) => [fileId(spec.columns(record)), record])),
    parse(value) {
      const record = spec.schema.parse(value);
      return { id: fileId(spec.columns(record)), record };
    },
    async insertNew(value) {
      const record = spec.schema.parse(value);
      const id = fileId(spec.columns(record));
      const compare = (existing: T | null) => (existing && same(existing, record) ? "SAME" as const : "TAKEN" as const);
      if (hasDatabaseUrl()) {
        // No lock: the key constraint decides, and thousands of locks are more than PostgreSQL has.
        await ensureSchema();
        const sql = getDb();
        const { count } = await sql`INSERT INTO ${sql(spec.table)} ${sql(rowOf(record))} ON CONFLICT (${sql(spec.key)}) DO NOTHING`;
        return count > 0 ? "CREATED" : compare(await collection.get(keyOf(record)));
      }
      return withStoreTransaction([lockKey(id)], async () => {
        const existing = await collection.get(keyOf(record));
        if (existing) return compare(existing);
        await collection.save(record);
        return "CREATED";
      });
    },
    async files() {
      const found: StoredFile[] = [];
      await eachFile((path, value) => {
        try {
          found.push({ path, id: fileId(spec.columns(value())) });
        } catch (error) {
          found.push({ path, problem: (error as Error).message });
        }
      });
      return found;
    },
    async rows() {
      const sql = getDb();
      const rows = await sql`SELECT ${sql(spec.key)}, ${sql(spec.dataColumn)} AS data FROM ${sql(spec.table)}`;
      return rows.map((row) => {
        const id = spec.key.map((column) => String(row[column])).join("@");
        try {
          open(row["data"], id);
          return { path: `${spec.table}/${id}`, id };
        } catch (error) {
          return { path: `${spec.table}/${id}`, id, problem: (error as Error).message };
        }
      });
    },
  });
  return collection;
}

/**
 * Another server can still hold a local copy that an earlier release wrote.
 * Without this it would answer with a record that was deleted.
 */
export async function rememberDeleted(sql: Db, kind: string, id: string): Promise<void> {
  await sql`INSERT INTO ap_deleted_records (kind, id) VALUES (${kind}, ${id}) ON CONFLICT (kind, id) DO NOTHING`;
}

/** PostgreSQL INTEGER columns reject fractions that SDK timers produce. */
export const wholeNumber = (value: number | undefined | null): number | null =>
  value === undefined || value === null ? null : Math.round(value);
