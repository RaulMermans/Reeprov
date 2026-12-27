/**
 * File-backed report store.
 *
 * Layout:
 *   .reeprov/reports/
 *     index.json         — array of SavedReportSummary, newest first
 *     {reportId}.json    — full SavedReport
 *
 * This implementation is swappable: callers depend only on ReportStore.
 * A save on a read-only file system answers `saved: false`. A damaged report is
 * an error when it is read, never "not found".
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ScanReport } from "@/lib/scanner/types";
import { buildSavedReportSummary, type ReportStore, type SavedReport, type SavedReportSummary, type SaveResult } from "./reportTypes";

import { getReeprovEnv } from "@/lib/config/env";
import { getReeprovHome } from "@/lib/storage/dataPath";
import { readOwnedJson, removeOwnedJson, writeOwnedJson } from "@/lib/storage/fileKey";
import { indexFile, settleStore, withStoreTransaction } from "@/lib/storage/storeTransaction";

// ── Store directory ───────────────────────────────────────────────────────────

function storeDir(): string {
  const storeDirEnv = getReeprovEnv("REEPROV_STORE_DIR");
  if (storeDirEnv) {
    return storeDirEnv.endsWith("reports")
      ? storeDirEnv
      : join(storeDirEnv, "reports");
  }
  const homeEnv = getReeprovEnv("REEPROV_HOME");
  if (homeEnv) {
    return join(homeEnv, "reports");
  }
  return join(getReeprovHome(), "reports");
}

const reportIdOf = (report: SavedReport) => report?.reportId;

async function rebuildIndex(): Promise<SavedReportSummary[]> {
  const reports: SavedReport[] = [];
  for (const name of await readdir(storeDir()).catch(() => [] as string[])) {
    if (!name.endsWith(".json") || name === "index.json") continue;
    try {
      const report = JSON.parse(await readFile(join(storeDir(), name), "utf8")) as SavedReport;
      buildSavedReportSummary(report);
      reports.push(report);
    } catch {
      // not a readable report
    }
  }
  return reports.sort((a, b) => b.savedAt.localeCompare(a.savedAt)).map(buildSavedReportSummary);
}

const index = indexFile<SavedReportSummary>({ path: () => join(storeDir(), "index.json"), idField: "reportId", rebuild: rebuildIndex });

// ── File-backed implementation ────────────────────────────────────────────────

export const fileReportStore: ReportStore = {
  async saveReport(report: ScanReport): Promise<SaveResult> {
    const reportId = report.reportId;
    const savedAt = new Date().toISOString();
    try {
      await withStoreTransaction([`report:${reportId}`], async () => {
        await writeOwnedJson<SavedReport>(storeDir(), reportId, ".json", reportIdOf, { ...report, savedAt });
        await index.put(buildSavedReportSummary(report));
      });
      return { saved: true, reportId, savedAt };
    } catch (err) {
      return { saved: false, reportId, warning: err instanceof Error ? err.message : "Unknown persistence error" };
    }
  },

  async listReports(filters?: { projectId?: string; limit?: number }): Promise<SavedReportSummary[]> {
    const entries = (await index.read()).filter((e) => !filters?.projectId || e.projectId === filters.projectId);
    return filters?.limit && filters.limit > 0 ? entries.slice(0, filters.limit) : entries;
  },

  async getReport(reportId: string): Promise<SavedReport | null> {
    await settleStore();
    return readOwnedJson<SavedReport>(storeDir(), reportId, ".json", reportIdOf);
  },

  async deleteReport(reportId: string): Promise<boolean> {
    return withStoreTransaction([`report:${reportId}`], async () => {
      const removed = await removeOwnedJson<SavedReport>(storeDir(), reportId, ".json", reportIdOf);
      if (removed) await index.remove(reportId);
      return removed;
    });
  },
};
