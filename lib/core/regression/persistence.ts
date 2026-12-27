/**
 * Regression Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - RegressionBaseline (immutable, auditable)
 * - RegressionGatePolicy (versioned)
 * - RegressionGateResult (immutable once executed)
 * - RegressionReport (immutable release evidence)
 *
 * Directory layout:
 * .reeprov/regressions/baselines/
 * .reeprov/regressions/policies/
 * .reeprov/regressions/gates/
 * .reeprov/regressions/reports/
 */

import {
  type RegressionBaseline,
  type RegressionGatePolicy,
  type RegressionGateResult,
  type RegressionReport,
  regressionBaselineSchema,
  regressionGatePolicySchema,
  regressionGateResultSchema,
  regressionReportSchema,
} from "../contracts/regression";
import { ApiError } from "@/lib/api/errors";
import { hashPayload } from "../capture/hashing";
import { recordCollection } from "@/lib/storage/recordCollection";

// ── 1. Baselines ─────────────────────────────────────────────────────────────

const baselines = recordCollection<RegressionBaseline>({
  dir: ["regressions", "baselines"],
  table: "ap_regression_baselines",
  dataColumn: "baseline_data",
  key: ["baseline_id"],
  schema: regressionBaselineSchema,
  orderBy: "approved_at",
  columns: (b) => ({
    baseline_id: b.baseline_id,
    project_id: b.project_id,
    agent_id: b.agent_id,
    run_id: b.run_id,
    configuration_hash: b.configuration_hash,
    eval_suite_id: b.eval_suite_id,
    eval_suite_version: b.eval_suite_version,
    dataset_id: b.dataset_id,
    dataset_version: b.dataset_version,
    approved_at: b.approved_at,
    approved_by: b.approved_by,
    label: b.label,
    release_version: b.release_version,
    evidence_hash: b.evidence_hash,
    status: b.status,
  }),
});

export const saveRegressionBaseline = (baseline: RegressionBaseline): Promise<void> => baselines.save(baseline);
export const getRegressionBaseline = (id: string): Promise<RegressionBaseline | null> => baselines.get({ baseline_id: id });
export const listRegressionBaselines = (projectId?: string): Promise<RegressionBaseline[]> => baselines.list({ project_id: projectId });
export const deleteProjectBaselines = (projectId: string): Promise<number> => baselines.removeWhere({ project_id: projectId });

// ── 2. Policies ──────────────────────────────────────────────────────────────

const policies = recordCollection<RegressionGatePolicy>({
  dir: ["regressions", "policies"],
  table: "ap_regression_gate_policies",
  dataColumn: "policy_data",
  key: ["policy_id", "version"],
  schema: regressionGatePolicySchema,
  orderBy: "policy_id",
  fileId: (c) => `${c["policy_id"]}@v${c["version"]}`,
  columns: (p) => ({ policy_id: p.policy_id, version: p.version, name: p.name }),
});

/** A policy version is immutable: decisions name it. */
export async function saveRegressionGatePolicy(policy: RegressionGatePolicy): Promise<RegressionGatePolicy> {
  const parsed = regressionGatePolicySchema.parse(policy);
  return policies.change([`${parsed.policy_id}@v${parsed.version}`], async () => {
    const existing = await getRegressionGatePolicy(parsed.policy_id, parsed.version);
    if (existing) {
      if (hashPayload(existing) === hashPayload(parsed)) return existing;
      throw new ApiError(409, "policy_version_conflict", `Gate policy '${parsed.policy_id}@${parsed.version}' already exists with other content. Save the change as a new version.`, true);
    }
    await policies.save(parsed);
    return parsed;
  });
}
export const getRegressionGatePolicy = (id: string, version = 1): Promise<RegressionGatePolicy | null> =>
  policies.get({ policy_id: id, version });
export const listRegressionGatePolicies = (): Promise<RegressionGatePolicy[]> => policies.list();

// ── 3. Gate Results ──────────────────────────────────────────────────────────

const gateResults = recordCollection<RegressionGateResult>({
  dir: ["regressions", "gates"],
  table: "ap_regression_gate_results",
  dataColumn: "gate_data",
  key: ["gate_id"],
  schema: regressionGateResultSchema,
  orderBy: "created_at",
  columns: (g) => ({
    gate_id: g.gate_id,
    policy_id: g.policy_id,
    policy_version: g.policy_version,
    baseline_id: g.baseline_id,
    candidate_run_id: g.candidate_run_id,
    candidate_config_hash: g.candidate_config_hash,
    status: g.status,
    created_at: g.created_at,
  }),
});

export const saveRegressionGateResult = (result: RegressionGateResult): Promise<void> => gateResults.save(result);
export const getRegressionGateResult = (id: string): Promise<RegressionGateResult | null> => gateResults.get({ gate_id: id });
export const listRegressionGateResults = (baselineId?: string): Promise<RegressionGateResult[]> => gateResults.list({ baseline_id: baselineId });
export const deleteGateResultsForBaseline = (baselineId: string): Promise<number> => gateResults.removeWhere({ baseline_id: baselineId });

// ── 4. Reports ───────────────────────────────────────────────────────────────

const reports = recordCollection<RegressionReport>({
  dir: ["regressions", "reports"],
  table: "ap_regression_reports",
  dataColumn: "report_data",
  key: ["report_id"],
  schema: regressionReportSchema,
  orderBy: "created_at",
  columns: (r) => ({
    report_id: r.report_id,
    project_id: r.project_id,
    baseline_id: r.baseline.baseline_id,
    candidate_run_id: r.candidate_run_id,
    status: r.gate_result.status,
    created_at: r.created_at,
  }),
});

export const saveRegressionReport = (report: RegressionReport): Promise<void> => reports.save(report);
export const getRegressionReport = (id: string): Promise<RegressionReport | null> => reports.get({ report_id: id });
export const listRegressionReports = (projectId?: string): Promise<RegressionReport[]> => reports.list({ project_id: projectId });
export const deleteProjectRegressionReports = (projectId: string): Promise<number> => reports.removeWhere({ project_id: projectId });
