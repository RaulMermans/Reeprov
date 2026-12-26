/**
 * One implementation of dual-backend persistence for immutable or versioned
 * evidence records (evaluations, baselines, gates, comparisons, replays, ...).
 *
 * Guarantees, equal on both backends:
 * - a save that resolves is durable in the authoritative store; a save that
 *   cannot reach it rejects, it never reports success;
 * - a read returns the authoritative record.
 *
 * With DATABASE_URL set, PostgreSQL is authoritative and the file is a local
 * copy. The file is read only when the database has no row, so records written
 * by releases that dropped failed database writes stay reachable. Without
 * DATABASE_URL the file is authoritative, written atomically.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ZodType } from "zod";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { ensureSchema } from "@/lib/db/migrate";
import { getReeprovEnv } from "@/lib/config/env";
import { fileKey, readOwnedJson, removeOwnedJson } from "./fileKey";
import { getReeprovHome } from "./dataPath";
import { writeFileAtomic } from "./runLock";

export type Db = ReturnType<typeof getDb>;
type Column = string | number | boolean | Date | null | undefined;
type Filter = Record<string, string | undefined>;

/** Directory that holds every file-backed store. */
export function storeRoot(): string {
  return getReeprovEnv("REEPROV_STORE_DIR") ?? getReeprovEnv("REEPROV_HOME") ?? getReeprovHome();
}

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
  /** Extra rows written in the same transaction. */
  children?: (sql: Db, record: T) => Promise<void>;
}

export function decodeJson(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

export function recordCollection<T>(spec: CollectionSpec<T>) {
  const suffix = spec.suffix ?? ".json";
  const dir = () => join(storeRoot(), ...spec.dir);
  const fileId = (columns: Record<string, Column>) => spec.fileId?.(columns) ?? String(columns[spec.key[0]!]);
  const idOf = (value: unknown) => {
    const parsed = spec.schema.safeParse(value);
    return parsed.success ? fileId(spec.columns(parsed.data)) : undefined;
  };
  const matches = (record: T, filter: Filter) => {
    const columns = spec.columns(record);
    return Object.entries(filter).every(([name, value]) => value === undefined || columns[name] === value);
  };

  async function fileRecords(): Promise<T[]> {
    const names = await readdir(dir()).catch(() => [] as string[]);
    const records: T[] = [];
    for (const name of names) {
      if (!name.endsWith(suffix)) continue;
      try {
        records.push(spec.schema.parse(JSON.parse(await readFile(join(dir(), name), "utf8"))));
      } catch {
        // an unreadable file is not a record
      }
    }
    return records;
  }

  const collection = {
    /** `guard` runs first in the write transaction and may refuse the write by throwing. */
    async save(record: T, guard?: (sql: Db) => Promise<void>): Promise<void> {
      const parsed = spec.schema.parse(record);
      const columns = spec.columns(parsed);
      if (hasDatabaseUrl()) {
        await ensureSchema();
        await getDb().begin(async (tx) => {
          const sql = tx as unknown as Db;
          await guard?.(sql);
          const row = Object.fromEntries(Object.entries(columns).map(([name, value]) => [name, value ?? null]));
          const values = { ...row, [spec.dataColumn]: sql.json((spec.dbData?.(parsed) ?? parsed) as never) };
          const updates = Object.keys(values).filter((name) => !spec.key.includes(name));
          await sql`
            INSERT INTO ${sql(spec.table)} ${sql(values)}
            ON CONFLICT (${sql(spec.key)}) DO UPDATE SET ${sql(values, updates)}
          `;
          await spec.children?.(sql, parsed);
        });
      }
      await writeFileAtomic(join(dir(), `${fileKey(fileId(columns))}${suffix}`), JSON.stringify(parsed, null, 2));
    },

    async get(key: Record<string, string | number>): Promise<T | null> {
      if (hasDatabaseUrl()) {
        await ensureSchema();
        const sql = getDb();
        const where = Object.entries(key).map(([name, value], i) => sql`${i ? sql`AND` : sql``} ${sql(name)} = ${value}`);
        const rows = await sql`SELECT ${sql(spec.dataColumn)} AS data FROM ${sql(spec.table)} WHERE ${where} LIMIT 1`;
        if (rows[0]) return spec.schema.parse(decodeJson(rows[0]["data"]));
      }
      const value = await readOwnedJson<unknown>(dir(), fileId(key), suffix, idOf);
      return value === null ? null : spec.schema.parse(value);
    },

    async list(filter: Filter = {}): Promise<T[]> {
      const stored: T[] = [];
      if (hasDatabaseUrl()) {
        await ensureSchema();
        const sql = getDb();
        const active = Object.entries(filter).filter(([, value]) => value !== undefined) as Array<[string, string]>;
        const where = active.length > 0 ? active.map(([name, value]) => sql`AND ${sql(name)} = ${value}`) : sql``;
        const rows = await sql`SELECT ${sql(spec.dataColumn)} AS data FROM ${sql(spec.table)} WHERE TRUE ${where}`;
        for (const row of rows) {
          const parsed = spec.schema.safeParse(decodeJson(row["data"]));
          if (parsed.success) stored.push(parsed.data);
        }
      }
      const seen = new Set(stored.map((record) => fileId(spec.columns(record))));
      for (const record of await fileRecords()) {
        const id = fileId(spec.columns(record));
        if (seen.has(id) || !matches(record, filter)) continue;
        seen.add(id);
        stored.push(record);
      }
      const order = (record: T) => String(spec.columns(record)[spec.orderBy] ?? "");
      return stored.sort((a, b) => order(b).localeCompare(order(a)));
    },

    async remove(key: Record<string, string | number>): Promise<void> {
      if (hasDatabaseUrl()) {
        await ensureSchema();
        const sql = getDb();
        const where = Object.entries(key).map(([name, value], i) => sql`${i ? sql`AND` : sql``} ${sql(name)} = ${value}`);
        await sql`DELETE FROM ${sql(spec.table)} WHERE ${where}`;
      }
      await removeOwnedJson<unknown>(dir(), fileId(key), suffix, idOf);
    },

    /** Removes every record that matches, and returns how many there were. */
    async removeWhere(filter: Filter, also: (record: T) => boolean = () => true): Promise<number> {
      const records = (await collection.list(filter)).filter(also);
      for (const record of records) {
        const columns = spec.columns(record);
        await collection.remove(Object.fromEntries(spec.key.map((name) => [name, columns[name] as string | number])));
      }
      return records.length;
    },
  };
  return collection;
}

/** PostgreSQL INTEGER columns reject fractions that SDK timers produce. */
export const wholeNumber = (value: number | undefined | null): number | null =>
  value === undefined || value === null ? null : Math.round(value);
