/**
 * Persistence for Context and Memory Intelligence Reports.
 *
 * Implements dual-mode persistence (File + Postgres) for derived intelligence reports.
 *
 * Invariant:
 * Intelligence reports reference run IDs and hashes; they never duplicate raw context
 * or memory blobs. RunArtifacts remain completely immutable.
 */

import {
  contextIntelligenceReportSchema,
  type ContextIntelligenceReport,
} from "../contracts/contextIntelligence";
import {
  memoryIntelligenceReportSchema,
  type MemoryIntelligenceReport,
} from "../contracts/memoryIntelligence";
import { recordCollection } from "@/lib/storage/recordCollection";

const context = recordCollection<ContextIntelligenceReport>({
  dir: ["intelligence", "context"],
  table: "ap_context_intelligence_reports",
  dataColumn: "report_data",
  key: ["report_id"],
  schema: contextIntelligenceReportSchema,
  orderBy: "created_at",
  columns: (r) => ({ report_id: r.report_id, run_id: r.run_id, schema_version: r.schema_version, created_at: r.generated_at }),
});

const memory = recordCollection<MemoryIntelligenceReport>({
  dir: ["intelligence", "memory"],
  table: "ap_memory_intelligence_reports",
  dataColumn: "report_data",
  key: ["report_id"],
  schema: memoryIntelligenceReportSchema,
  orderBy: "created_at",
  columns: (r) => ({ report_id: r.report_id, run_id: r.run_id, schema_version: r.schema_version, created_at: r.generated_at }),
});

/** Finds a report by its own id, else the newest report of the run with that id. */
async function find<T>(collection: ReturnType<typeof recordCollection<T>>, reportOrRunId: string): Promise<T | null> {
  return (await collection.get({ report_id: reportOrRunId })) ?? (await collection.list({ run_id: reportOrRunId }))[0] ?? null;
}

export const saveContextIntelligenceReport = (report: ContextIntelligenceReport): Promise<void> => context.save(report);
export const getContextIntelligenceReport = (id: string): Promise<ContextIntelligenceReport | null> => find(context, id);
export const loadContextIntelligenceReport = getContextIntelligenceReport;
export const listContextIntelligenceReports = (): Promise<ContextIntelligenceReport[]> => context.list();

export const saveMemoryIntelligenceReport = (report: MemoryIntelligenceReport): Promise<void> => memory.save(report);
export const getMemoryIntelligenceReport = (id: string): Promise<MemoryIntelligenceReport | null> => find(memory, id);
export const loadMemoryIntelligenceReport = getMemoryIntelligenceReport;
export const listMemoryIntelligenceReports = (): Promise<MemoryIntelligenceReport[]> => memory.list();

export async function deleteIntelligenceForRun(runId: string): Promise<number> {
  return (await context.removeWhere({ run_id: runId })) + (await memory.removeWhere({ run_id: runId }));
}
