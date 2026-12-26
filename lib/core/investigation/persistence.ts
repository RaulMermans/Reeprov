/**
 * Investigation persistence (file or Postgres, see recordCollection) with
 * optimistic concurrency on `version`.
 */

import { investigationSchema, type Investigation } from "../contracts/investigation";
import { hasDatabaseUrl } from "../../db/client";
import { withRunWriteLock } from "@/lib/runs/runStore";
import { recordCollection } from "@/lib/storage/recordCollection";

const investigations = recordCollection<Investigation>({
  dir: ["investigations"],
  table: "ap_investigations",
  dataColumn: "investigation_data",
  key: ["investigation_id"],
  schema: investigationSchema,
  orderBy: "updated_at",
  columns: (i) => ({
    investigation_id: i.id,
    project_id: i.projectId,
    baseline_run_id: i.baselineRunId,
    status: i.status,
    version: i.version,
    updated_at: i.updatedAt,
  }),
});

export class InvestigationConcurrencyError extends Error {
  constructor(public readonly currentVersion: number) {
    super("investigation_version_conflict");
    this.name = "InvestigationConcurrencyError";
  }
}

export const getInvestigation = (id: string): Promise<Investigation | null> => investigations.get({ investigation_id: id });
export const deleteProjectInvestigations = (projectId: string): Promise<number> => investigations.removeWhere({ project_id: projectId });

export async function listInvestigations(filter?: {
  projectId?: string;
  status?: string;
  baselineRunId?: string;
  q?: string;
}): Promise<Investigation[]> {
  return applyListFilter(await investigations.list({ project_id: filter?.projectId }), filter);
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

/**
 * Saves the next version. With `expectedVersion`, a writer that read an older
 * version is refused: on one host by the lock, across hosts by the database.
 */
export async function saveInvestigation(investigation: Investigation, expectedVersion?: number): Promise<Investigation> {
  const next = { ...investigationSchema.parse(investigation), updatedAt: new Date().toISOString() };
  return withRunWriteLock(`investigation:${next.id}`, async () => {
    if (expectedVersion !== undefined) {
      const current = await getInvestigation(next.id);
      if (current?.version !== expectedVersion) throw new InvestigationConcurrencyError(current?.version ?? -1);
    }
    await investigations.save(next, hasDatabaseUrl() && expectedVersion !== undefined
      ? async (sql) => {
          await sql`SELECT pg_advisory_xact_lock(hashtext(${`reeprov:investigation:${next.id}`}))`;
          const [row] = await sql`SELECT version FROM ap_investigations WHERE investigation_id = ${next.id}`;
          if (row && Number(row["version"]) !== expectedVersion) throw new InvestigationConcurrencyError(Number(row["version"]));
        }
      : undefined);
    return next;
  });
}
