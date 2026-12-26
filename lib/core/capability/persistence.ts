/**
 * Capability Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - CapabilitySnapshot (immutable once captured)
 * - CapabilityDriftReport (versioned comparison evidence)
 *
 * Directory layout:
 * .reeprov/capabilities/snapshots/
 * .reeprov/capabilities/drift/
 */

import {
  type CapabilitySnapshot,
  type CapabilityDriftReport,
  type CapabilityHistory,
  capabilitySnapshotSchema,
  capabilityDriftReportSchema,
  capabilityHistorySchema,
} from "../contracts/capability";
import { recordCollection } from "@/lib/storage/recordCollection";

const snapshots = recordCollection<CapabilitySnapshot>({
  dir: ["capabilities", "snapshots"],
  table: "ap_capability_snapshots",
  dataColumn: "snapshot_data",
  key: ["capability_snapshot_id"],
  schema: capabilitySnapshotSchema,
  orderBy: "captured_at",
  columns: (s) => ({
    capability_snapshot_id: s.capability_snapshot_id,
    project_id: s.project_id,
    agent_id: s.agent_id,
    agent_version: s.agent_version,
    configuration_hash: s.configuration_hash,
    suite_id: s.suite_id,
    suite_version: s.suite_version,
    dataset_id: s.dataset_id,
    dataset_version: s.dataset_version,
    overall_status: s.overall_status,
    evidence_quality: s.evidence_quality,
    captured_at: s.captured_at,
  }),
});

export const saveCapabilitySnapshot = (snapshot: CapabilitySnapshot): Promise<void> => snapshots.save(snapshot);
export const getCapabilitySnapshot = (id: string): Promise<CapabilitySnapshot | null> => snapshots.get({ capability_snapshot_id: id });

/** Oldest first: callers read this as a history. */
export async function listCapabilitySnapshots(agentId?: string): Promise<CapabilitySnapshot[]> {
  return (await snapshots.list({ agent_id: agentId })).reverse();
}

const driftReports = recordCollection<CapabilityDriftReport>({
  dir: ["capabilities", "drift"],
  table: "ap_capability_drift_reports",
  dataColumn: "report_data",
  key: ["report_id"],
  schema: capabilityDriftReportSchema,
  orderBy: "created_at",
  columns: (r) => ({
    report_id: r.report_id,
    baseline_snapshot_id: r.baseline_snapshot_id,
    candidate_snapshot_id: r.candidate_snapshot_id,
    agent_id: r.agent_id,
    baseline_version: r.baseline_version,
    candidate_version: r.candidate_version,
    overall_drift: r.overall_drift,
    created_at: r.created_at,
  }),
});

export const saveCapabilityDriftReport = (report: CapabilityDriftReport): Promise<void> => driftReports.save(report);
export const getCapabilityDriftReport = (id: string): Promise<CapabilityDriftReport | null> => driftReports.get({ report_id: id });
export const listCapabilityDriftReports = (): Promise<CapabilityDriftReport[]> => driftReports.list();

export async function getCapabilityHistory(agentId: string): Promise<CapabilityHistory> {
  return capabilityHistorySchema.parse({ agent_id: agentId, snapshots: await listCapabilitySnapshots(agentId) });
}

/** Deletes a project's capability snapshots and the drift reports built on them. */
export async function deleteProjectCapabilities(projectId: string): Promise<number> {
  const ids = new Set((await snapshots.list({ project_id: projectId })).map((s) => s.capability_snapshot_id));
  const drift = await driftReports.removeWhere({}, (r) => ids.has(r.baseline_snapshot_id) || ids.has(r.candidate_snapshot_id));
  return drift + (await snapshots.removeWhere({ project_id: projectId }));
}
