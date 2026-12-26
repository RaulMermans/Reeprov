/**
 * Policy Drift Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - PolicyBehaviorSnapshot (immutable audit record)
 * - PolicyDriftReport (versioned comparison evidence)
 *
 * Directory layout:
 * .reeprov/policy-drift/snapshots/
 * .reeprov/policy-drift/reports/
 */

import {
  type PolicyBehaviorSnapshot,
  type PolicyDriftReport,
  policyBehaviorSnapshotSchema,
  policyDriftReportSchema,
} from "../contracts/policyDrift";
import { recordCollection } from "@/lib/storage/recordCollection";

const snapshots = recordCollection<PolicyBehaviorSnapshot>({
  dir: ["policy-drift", "snapshots"],
  table: "ap_policy_snapshots",
  dataColumn: "snapshot_data",
  key: ["policy_snapshot_id"],
  schema: policyBehaviorSnapshotSchema,
  orderBy: "captured_at",
  columns: (s) => ({
    policy_snapshot_id: s.policy_snapshot_id,
    project_id: s.project_id,
    run_id: s.run_id,
    policy_id: s.policy_id,
    policy_version: s.policy_version,
    configuration_hash: s.configuration_hash,
    captured_at: s.captured_at,
  }),
});

export const savePolicyBehaviorSnapshot = (snapshot: PolicyBehaviorSnapshot): Promise<void> => snapshots.save(snapshot);
export const getPolicyBehaviorSnapshot = (id: string): Promise<PolicyBehaviorSnapshot | null> => snapshots.get({ policy_snapshot_id: id });
export const listPolicyBehaviorSnapshots = (): Promise<PolicyBehaviorSnapshot[]> => snapshots.list();

const reports = recordCollection<PolicyDriftReport>({
  dir: ["policy-drift", "reports"],
  table: "ap_policy_drift_reports",
  dataColumn: "report_data",
  key: ["drift_report_id"],
  schema: policyDriftReportSchema,
  orderBy: "created_at",
  columns: (r) => ({
    drift_report_id: r.drift_report_id,
    baseline_snapshot_id: r.baseline_snapshot_id,
    candidate_snapshot_id: r.candidate_snapshot_id,
    baseline_run_id: r.baseline_run_id,
    candidate_run_id: r.candidate_run_id,
    has_critical_drift: r.has_critical_drift,
    created_at: r.created_at,
  }),
});

export const savePolicyDriftReport = (report: PolicyDriftReport): Promise<void> => reports.save(report);
export const getPolicyDriftReport = (id: string): Promise<PolicyDriftReport | null> => reports.get({ drift_report_id: id });
export const listPolicyDriftReports = (): Promise<PolicyDriftReport[]> => reports.list();

/** Deletes a project's policy snapshots and the drift reports built on them. */
export async function deleteProjectPolicyEvidence(projectId: string): Promise<number> {
  const ids = new Set((await snapshots.list({ project_id: projectId })).map((s) => s.policy_snapshot_id));
  const drift = await reports.removeWhere({}, (r) => ids.has(r.baseline_snapshot_id) || ids.has(r.candidate_snapshot_id));
  return drift + (await snapshots.removeWhere({ project_id: projectId }));
}
