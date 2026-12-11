import { access, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { investigationSchema, type Investigation } from "../contracts/investigation";
import { getDb, hasDatabaseUrl } from "../../db/client";
import { ensureSchema } from "../../db/migrate";
import { getReeprovEnv } from "@/lib/config/env";
import { getReeprovHome } from "@/lib/storage/dataPath";
import { withRunWriteLock } from "@/lib/runs/runStore";
import { writeFileAtomic } from "@/lib/storage/runLock";

function investigationsDir(): string {
  const base =
    getReeprovEnv("REEPROV_STORE_DIR") ??
    getReeprovEnv("REEPROV_HOME") ??
    getReeprovHome();
  return join(base, "investigations");
}

function safeId(id: string): string {
  return id.replace(/[^a-z0-9_-]/gi, "");
}

function investigationFilePath(id: string): string {
  return join(investigationsDir(), `${safeId(id)}.json`);
}

async function ensureDir(): Promise<void> {
  const dir = investigationsDir();
  try {
    await access(dir);
  } catch {
    await mkdir(dir, { recursive: true });
  }
}

export class InvestigationConcurrencyError extends Error {
  constructor(public readonly currentVersion: number) {
    super("investigation_version_conflict");
    this.name = "InvestigationConcurrencyError";
  }
}

export async function getInvestigation(id: string): Promise<Investigation | null> {
  if (hasDatabaseUrl()) {
    try {
      await ensureSchema();
      const sql = getDb();
      const rows = await sql`SELECT investigation_data FROM ap_investigations WHERE investigation_id = ${id}`;
      if (rows.length > 0) {
        const raw = typeof rows[0].investigation_data === "string"
          ? JSON.parse(rows[0].investigation_data)
          : rows[0].investigation_data;
        return investigationSchema.parse(raw);
      }
    } catch {
      // file fallback
    }
  }
  try {
    const raw = await readFile(investigationFilePath(id), "utf8");
    return investigationSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function listInvestigations(filter?: {
  projectId?: string;
  status?: string;
  baselineRunId?: string;
  q?: string;
}): Promise<Investigation[]> {
  const items: Investigation[] = [];
  if (hasDatabaseUrl()) {
    try {
      await ensureSchema();
      const sql = getDb();
      const rows = filter?.projectId
        ? await sql`SELECT investigation_data FROM ap_investigations WHERE project_id = ${filter.projectId} ORDER BY updated_at DESC`
        : await sql`SELECT investigation_data FROM ap_investigations ORDER BY updated_at DESC`;
      for (const row of rows) {
        const raw = typeof row.investigation_data === "string" ? JSON.parse(row.investigation_data) : row.investigation_data;
        items.push(investigationSchema.parse(raw));
      }
      return applyListFilter(items, filter);
    } catch {
      // file
    }
  }
  try {
    const files = await readdir(investigationsDir());
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(investigationsDir(), file), "utf8");
        items.push(investigationSchema.parse(JSON.parse(raw)));
      } catch {
        // skip
      }
    }
  } catch {
    // missing dir
  }
  return applyListFilter(items, filter);
}

function applyListFilter(items: Investigation[], filter?: {
  projectId?: string;
  status?: string;
  baselineRunId?: string;
  q?: string;
}): Investigation[] {
  const q = filter?.q?.trim().toLowerCase();
  return items
    .filter((item) => !filter?.projectId || item.projectId === filter.projectId)
    .filter((item) => !filter?.status || item.status === filter.status)
    .filter((item) => !filter?.baselineRunId || item.baselineRunId === filter.baselineRunId)
    .filter((item) => {
      if (!q) return true;
      return item.title.toLowerCase().includes(q)
        || item.id.toLowerCase().includes(q)
        || item.baselineRunId.toLowerCase().includes(q)
        || (item.description ?? "").toLowerCase().includes(q);
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveInvestigation(investigation: Investigation, expectedVersion?: number): Promise<Investigation> {
  const parsed = investigationSchema.parse(investigation);
  return withRunWriteLock(`investigation:${parsed.id}`, async () => {
    const current = await getInvestigation(parsed.id);
    if (expectedVersion !== undefined) {
      if (!current || current.version !== expectedVersion) {
        throw new InvestigationConcurrencyError(current?.version ?? -1);
      }
    }
    const next = { ...parsed, updatedAt: new Date().toISOString() };
    if (hasDatabaseUrl()) {
      try {
        await ensureSchema();
        const sql = getDb();
        if (expectedVersion !== undefined) {
          const updated = await sql`
            UPDATE ap_investigations
            SET status = ${next.status},
                version = ${next.version},
                updated_at = ${next.updatedAt},
                investigation_data = ${JSON.stringify(next)}
            WHERE investigation_id = ${next.id}
              AND version = ${expectedVersion}
            RETURNING investigation_id
          `;
          if (updated.length === 0) {
            const existing = await sql`SELECT version FROM ap_investigations WHERE investigation_id = ${next.id}`;
            if (existing.length > 0) {
              throw new InvestigationConcurrencyError(Number(existing[0]?.["version"] ?? -1));
            }
            await sql`
              INSERT INTO ap_investigations (
                investigation_id, project_id, baseline_run_id, status, version, updated_at, investigation_data
              ) VALUES (
                ${next.id}, ${next.projectId}, ${next.baselineRunId}, ${next.status}, ${next.version}, ${next.updatedAt}, ${JSON.stringify(next)}
              )
            `;
          }
        } else {
          await sql`
            INSERT INTO ap_investigations (
              investigation_id, project_id, baseline_run_id, status, version, updated_at, investigation_data
            ) VALUES (
              ${next.id}, ${next.projectId}, ${next.baselineRunId}, ${next.status}, ${next.version}, ${next.updatedAt}, ${JSON.stringify(next)}
            )
            ON CONFLICT (investigation_id) DO UPDATE SET
              status = EXCLUDED.status,
              version = EXCLUDED.version,
              updated_at = EXCLUDED.updated_at,
              investigation_data = EXCLUDED.investigation_data
          `;
        }
      } catch (error) {
        if (error instanceof InvestigationConcurrencyError) throw error;
        // file remains authoritative when the database is unavailable
      }
    }
    await ensureDir();
    await writeFileAtomic(investigationFilePath(next.id), JSON.stringify(next, null, 2));
    return next;
  });
}
