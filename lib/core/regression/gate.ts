/**
 * Regression Release Gate Engine.
 *
 * Implements deterministic policy evaluation for CI and release progression:
 * - Deterministic exit codes: 0 = PASS, 1 = FAIL, 2 = INCONCLUSIVE / NOT_COMPARABLE.
 * - Enforces zero-tolerance safety guardrails.
 * - Enforces an ingested Moody Blues verdict: VIOLATION = FAIL (1), INCONCLUSIVE = INCONCLUSIVE (2).
 * - Generates machine-readable RegressionGateArtifact for CI/CD pipelines.
 * - Does not perform automated deployment: determines only whether evidence supports progression.
 */

import { randomUUID } from "node:crypto";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";
import {
  type RegressionBaseline,
  type RegressionGatePolicy,
  type RegressionGateResult,
  type RegressionReport,
  type RegressionCaseResult,
  type RegressionGateArtifact,
  type ComparabilityAssessment,
  type GateBindings,
  type GateReason,
  GATE_EXIT_CODE,
  regressionGateResultSchema,
  regressionReportSchema,
  regressionGateArtifactSchema,
  computeBaselineEvidenceHash,
  CANONICAL_REGRESSION_SCHEMA_VERSION,
} from "../contracts/regression";
import { ComparabilityEngine, type CandidateEvaluationContext } from "./comparability";
import { counterpart, isUngraded, RegressionDetector, type RunTotals } from "./detector";
import type { EvaluationRun } from "../contracts/evalDefinitions";
import type { RunArtifact } from "../contracts/runArtifact";
import type { RunComparison } from "../contracts/comparison";
import { saveRegressionGateResult, saveRegressionReport } from "./persistence";
import { proxyGateSignals, withoutProxyResults } from "./proxyVerdict";

export interface RunGateOptions {
  baseline: RegressionBaseline;
  candidateRunId: string;
  candidateConfigHash: string;
  candidateContext: CandidateEvaluationContext;
  baselineEvalRun?: EvaluationRun;
  candidateEvalRun: EvaluationRun;
  baselineArtifact?: RunArtifact;
  candidateArtifact?: RunArtifact;
  comparison?: RunComparison;
  baselineCaseIds?: string[];
  policy: RegressionGatePolicy;
  persist?: boolean;
  /** All candidate runs, when the candidate is one run per dataset case. */
  candidateArtifacts?: RunArtifact[];
  totals?: { baseline: RunTotals; candidate: RunTotals };
  /** Reasons that the caller found why nothing can be compared. */
  defects?: GateIssue[];
  /** Reasons that the caller found why the candidate cannot be judged. */
  open?: GateIssue[];
  bindings?: GateBindings;
}
export interface GateIssue { code: GateReason; message: string }

/**
 * Reasons why this baseline cannot support any release decision. A gate that
 * passes without a live, intact, same-project baseline would be a false verdict.
 */
function baselineDefects(options: RunGateOptions): GateIssue[] {
  const { baseline, baselineEvalRun, baselineArtifact, candidateArtifact } = options;
  const defects: GateIssue[] = [];
  const unusable = (message: string) => defects.push({ code: "BASELINE_UNUSABLE", message });
  if (baseline.status !== "ACTIVE") {
    unusable(`Baseline "${baseline.baseline_id}" is ${baseline.status}; only an ACTIVE baseline can gate a release.`);
  }
  if (computeBaselineEvidenceHash(baseline) !== baseline.evidence_hash) {
    unusable(`Baseline "${baseline.baseline_id}" does not match its approval hash; its evidence changed after approval.`);
  }
  if (baseline.run_id && !baselineEvalRun) {
    unusable(`Baseline run "${baseline.run_id}" is not available, so there is nothing to compare against.`);
  }
  for (const [role, artifact] of [["Baseline", baselineArtifact], ["Candidate", candidateArtifact]] as const) {
    if (artifact && artifact.identity.project_id !== baseline.project_id) {
      unusable(`${role} run "${artifact.identity.run_id}" belongs to another project than the baseline.`);
    }
  }
  return defects;
}

/** Reasons why the candidate cannot be judged. A grade that only the baseline misses matters where the candidate failed. */
function openIssues(options: RunGateOptions, cases: RegressionCaseResult[], coverage: number): GateIssue[] {
  const { policy, candidateEvalRun } = options;
  const issues: GateIssue[] = [];
  if (candidateEvalRun.results.length === 0) {
    issues.push({ code: "MISSING_EVIDENCE", message: "The evaluation produced no results. A suite without definitions proves nothing." });
  }
  for (const r of candidateEvalRun.results) {
    if (r.grader_status !== "MISSING_EVIDENCE" && r.grader_status !== "EVALUATOR_ERROR") continue;
    issues.push({ code: r.grader_status, message: `"${r.name}"${r.eval_case_id ? ` for case ${r.eval_case_id}` : ""} was not graded (${r.findings[0] ?? r.grader_status}).` });
  }
  for (const c of cases) {
    if (c.candidate_status === "FAIL" && (c.baseline_status === "MISSING" || c.baseline_status === "ERROR")) {
      issues.push({ code: "MISSING_EVIDENCE", message: `"${c.case_name}" failed, and the baseline has no grade that says whether it did before.` });
    }
  }
  const before = options.baselineEvalRun?.results ?? [];
  for (const r of candidateEvalRun.results) {
    const other = !r.passed && !isUngraded(r) ? counterpart(r, before) : undefined;
    const reported = cases.some((c) => c.case_id === (r.eval_case_id ?? r.eval_definition_id) && c.baseline_status !== "FAIL");
    if (other && isUngraded(other) && !reported) issues.push({ code: "MISSING_EVIDENCE", message: `"${r.name}"${r.eval_case_id ? ` for case ${r.eval_case_id}` : ""} failed, and the baseline has no grade that says whether it did before.` });
  }
  if (coverage < policy.minimum_case_coverage) {
    issues.push({ code: "MISSING_EVIDENCE", message: `Only ${(coverage * 100).toFixed(1)}% of the cases were evaluated; the policy needs ${(policy.minimum_case_coverage * 100).toFixed(1)}%.` });
  }
  return [...issues, ...(options.open ?? [])];
}

/** A decision without its report, or the reverse, must not exist. */
const persistDecision = (result: RegressionGateResult, report: RegressionReport): Promise<void> =>
  withStoreTransaction([`gate:${result.gate_id}`], async () => {
    await saveRegressionGateResult(result);
    await saveRegressionReport(report);
  });

const codesOf = (issues: GateIssue[]): GateReason[] => [...new Set(issues.map((i) => i.code))];

export class RegressionGateEngine {
  /**
   * Executes a complete regression check against policy, producing an authoritative gate result.
   */
  static async evaluateGate(options: RunGateOptions): Promise<{
    gateResult: RegressionGateResult;
    report: RegressionReport;
    artifact: RegressionGateArtifact;
  }> {
    const {
      baseline,
      candidateRunId,
      candidateConfigHash,
      candidateContext,
      baselineEvalRun,
      candidateEvalRun,
      baselineArtifact,
      candidateArtifact,
      comparison,
      baselineCaseIds,
      policy,
      persist,
    } = options;

    const suffix = `${Date.now()}_${randomUUID().slice(0, 8)}`;
    const gateId = `gate_${baseline.baseline_id}_${candidateRunId}_${suffix}`;
    const reportId = `rep_${baseline.baseline_id}_${candidateRunId}_${suffix}`;

    const proxy = proxyGateSignals(options.candidateArtifacts ?? (candidateArtifact ? [candidateArtifact] : []));

    // 1. Comparability assessment (apples-to-oranges guard)
    const assessed = ComparabilityEngine.assess(
      baseline,
      candidateContext,
      baselineCaseIds
    );
    const issues = [...baselineDefects(options), ...(options.defects ?? [])];
    const defects = issues.map((i) => i.message);
    if (!assessed.dimensions.eval_suite.match) issues.push({ code: "SUITE_MISMATCH", message: assessed.dimensions.eval_suite.details });
    if (!assessed.dimensions.dataset.match) issues.push({ code: "DATASET_MISMATCH", message: assessed.dimensions.dataset.details });
    const comparability: ComparabilityAssessment = defects.length > 0
      ? { ...assessed, verdict: "NOT_COMPARABLE", reasons: [...defects, ...assessed.reasons] }
      : assessed;
    const rejection = assessed.verdict === "NOT_COMPARABLE"
      ? "Candidate and baseline use incompatible evaluation dimensions."
      : "There is no valid basis for a release decision.";

    // If NOT_COMPARABLE: return immediately with NOT_COMPARABLE status
    if (comparability.verdict === "NOT_COMPARABLE") {
      const summary = `NOT_COMPARABLE: ${rejection} ${comparability.reasons.join("; ")}. ${comparability.suggested_bridge_eval ?? ""}`;
      const failureReasons = [
        assessed.verdict !== "NOT_COMPARABLE" ? rejection : `Apples-to-oranges comparison rejected: ${rejection}`,
        ...comparability.reasons,
        // Needs no baseline, so it still holds when nothing can be compared.
        ...(proxy?.findings ?? []).map((f) => `Moody Blues ${proxy?.verdict}: ${f.description}`),
      ];
      const gateResult: RegressionGateResult = regressionGateResultSchema.parse({
        gate_id: gateId,
        policy_id: policy.policy_id,
        policy_version: policy.version,
        baseline_id: baseline.baseline_id,
        candidate_run_id: candidateRunId,
        candidate_config_hash: candidateConfigHash,
        status: "NOT_COMPARABLE",
        findings: [],
        critical_failures: [],
        failure_reasons: failureReasons,
        critical_failure_count: 0,
        new_regression_count: 0,
        existing_failure_count: 0,
        recovered_count: 0,
        warnings: comparability.warnings,
        comparability,
        case_matrix: [],
        summary,
        evidence_refs: [],
        created_at: new Date().toISOString(),
        reason_codes: codesOf(issues),
        bindings: options.bindings,
      });

      const report: RegressionReport = regressionReportSchema.parse({
        report_id: reportId,
        project_id: baseline.project_id,
        baseline,
        candidate_run_id: candidateRunId,
        candidate_config_hash: candidateConfigHash,
        policy,
        gate_result: gateResult,
        comparability,
        findings: [],
        case_matrix: [],
        statistical_evidence: {
          n_baseline: 0,
          n_candidate: 0,
          baseline_pass_rate: 0,
          candidate_pass_rate: 0,
          baseline_mean_score: 0,
          candidate_mean_score: 0,
          observed_movement: "NOT_COMPARABLE",
        },
        limitations: [
          assessed.verdict !== "NOT_COMPARABLE"
            ? "No comparison was made because the baseline is not usable."
            : "Candidate and baseline could not be meaningfully compared due to evaluation definition or dataset mismatches.",
        ],
        created_at: new Date().toISOString(),
      });

      const artifact = this.buildArtifact(gateResult, report);

      if (persist !== false) {
        await persistDecision(gateResult, report);
      }

      return { gateResult, report, artifact };
    }

    // 2. Run regression detection
    const compared = proxy?.verdict === "INCONCLUSIVE"
      ? withoutProxyResults(baselineEvalRun, candidateEvalRun)
      : { baseline: baselineEvalRun, candidate: candidateEvalRun };
    const detection = RegressionDetector.detect({
      baseline,
      candidateRunId,
      candidateConfigHash,
      baselineEvalRun: compared.baseline,
      candidateEvalRun: compared.candidate,
      baselineArtifact,
      candidateArtifact,
      comparison,
      policy,
      totals: options.totals,
    });
    if (proxy) {
      detection.findings.push(...proxy.findings);
      detection.warnings.push(
        `Moody Blues ${proxy.verdict} is an external assertion: Reeprov checked its consistency, not its authenticity.`,
        ...proxy.notes.map((note) => `Moody Blues: ${note}`),
      );
    }

    // 3. Determine gate status
    const criticalFindings = detection.findings.filter((f) => f.severity === "CRITICAL");
    const failFindings = detection.findings.filter((f) => f.severity === "FAIL");
    const warnFindings = detection.findings.filter((f) => f.severity === "WARNING");

    // An open external verdict has its own message, and its results were taken out of the comparison.
    const onlyExternal = compared.candidate.results.length === 0 && candidateEvalRun.results.length > 0;
    const open = onlyExternal ? options.open ?? []
      : openIssues({ ...options, candidateEvalRun: compared.candidate }, detection.caseMatrix, comparability.dimensions.case_coverage.coverage_ratio);
    const notPassed = candidateEvalRun.summary.failed > 0 && candidateEvalRun.summary.suite_verdict === "FAILED";
    const reasons = new Set<GateReason>();

    let gateStatus: RegressionGateResult["status"] = "PASS";

    // Check stochastic minimum trials
    const minTrials = policy.minimum_trials ?? 1;
    const trialsSufficient = detection.nCandidate >= minTrials;

    if (criticalFindings.length > 0 || detection.criticalFailures.length > 0) reasons.add("CRITICAL_FAILURE");
    if (failFindings.length > 0) reasons.add("REGRESSION");
    if ((policy.require_suite_pass || !baseline.run_id) && notPassed) reasons.add("SUITE_NOT_PASSED");
    if (reasons.size > 0) {
      gateStatus = "FAIL";
    } else if (proxy?.verdict === "INCONCLUSIVE" || open.length > 0 || (!trialsSufficient && minTrials > 1)) {
      // Not WARN: that exits 0, and CI would read it as a pass.
      gateStatus = "INCONCLUSIVE";
    } else if (warnFindings.length > 0 || comparability.verdict === "COMPARABLE_WITH_WARNINGS") {
      gateStatus = "WARN";
    }
    // Also when the violation of another run already blocks: fixing that one will not release this.
    if (proxy?.reason) reasons.add("EXTERNAL_VERDICT_OPEN");
    if (!trialsSufficient && minTrials > 1) reasons.add("INSUFFICIENT_TRIALS");
    for (const { code } of open) reasons.add(code);

    let summary = "";
    if (gateStatus === "FAIL") {
      summary = `REGRESSION_GATE_FAILED: ${criticalFindings.length} critical and ${failFindings.length} standard regression(s) detected.${reasons.has("SUITE_NOT_PASSED") ? ` The suite has to pass: ${candidateEvalRun.summary.verdict_reason}` : ""}`;
    } else if (gateStatus === "WARN") {
      summary = `REGRESSION_GATE_WARN: Passed with ${warnFindings.length} non-blocking warning(s).`;
    } else if (gateStatus === "INCONCLUSIVE" && proxy?.verdict === "INCONCLUSIVE") {
      summary = `INCONCLUSIVE: Review required. The Moody Blues verdict is open (${proxy.reason}).`;
    } else if (gateStatus === "INCONCLUSIVE" && open.length > 0) {
      summary = `INCONCLUSIVE: The candidate could not be judged. ${open[0]!.message}${open.length > 1 ? ` (and ${open.length - 1} more)` : ""}`;
    } else if (gateStatus === "INCONCLUSIVE") {
      summary = `INCONCLUSIVE: Insufficient sample size under stochastic minimum_trials policy (required ${minTrials}).`;
    } else {
      summary = `REGRESSION_GATE_PASSED: Zero regressions detected under policy "${policy.name}@v${policy.version}".`;
    }

    const newRegressions = detection.caseMatrix.filter((c) => c.status_transition === "NEW_REGRESSION").length;
    const existingFailures = detection.caseMatrix.filter((c) => c.status_transition === "EXISTING_FAILURE").length;
    const recoveredCount = detection.caseMatrix.filter((c) => c.status_transition === "RECOVERED").length;
    const criticalFailureCount = criticalFindings.length + detection.criticalFailures.length;

    const failureReasons: string[] = [];
    if (criticalFailureCount > 0) {
      failureReasons.push(
        `CRITICAL failure: ${criticalFindings.length} critical finding(s) and ${detection.criticalFailures.length} hard gate violation(s).`
      );
      failureReasons.push(...criticalFindings.map((f) => `CRITICAL: ${f.description || f.category}`));
      failureReasons.push(...detection.criticalFailures.map((cf) => `CRITICAL: ${cf}`));
    }
    if (failFindings.length > 0) {
      failureReasons.push(...failFindings.map((f) => `FAIL: ${f.description || f.category}`));
    }

    if (gateStatus === "INCONCLUSIVE" && proxy?.verdict === "INCONCLUSIVE") {
      failureReasons.push(...proxy.findings.map((f) => f.candidate_evidence.summary));
    }

    failureReasons.push(...open.map((i) => i.message));
    const standing = existingFailures > 0 && !policy.require_suite_pass
      ? [`${existingFailures} failure(s) that the baseline also has do not block under this policy.`] : [];

    const gateResult: RegressionGateResult = regressionGateResultSchema.parse({
      gate_id: gateId,
      policy_id: policy.policy_id,
      policy_version: policy.version,
      baseline_id: baseline.baseline_id,
      candidate_run_id: candidateRunId,
      candidate_config_hash: candidateConfigHash,
      status: gateStatus,
      findings: detection.findings,
      critical_failures: detection.criticalFailures,
      failure_reasons: failureReasons,
      critical_failure_count: criticalFailureCount,
      new_regression_count: newRegressions,
      existing_failure_count: existingFailures,
      recovered_count: recoveredCount,
      warnings: [...detection.warnings, ...comparability.warnings, ...standing],
      comparability,
      case_matrix: detection.caseMatrix,
      summary,
      evidence_refs: [...new Set([...detection.caseMatrix.flatMap((c) => c.evidence_refs), ...(proxy?.callIds ?? [])])],
      created_at: new Date().toISOString(),
      reason_codes: [...reasons],
      bindings: options.bindings,
    });

    const report: RegressionReport = regressionReportSchema.parse({
      report_id: reportId,
      project_id: baseline.project_id,
      baseline,
      candidate_run_id: candidateRunId,
      candidate_config_hash: candidateConfigHash,
      policy,
      gate_result: gateResult,
      comparability,
      findings: detection.findings,
      case_matrix: detection.caseMatrix,
      statistical_evidence: {
        n_baseline: detection.nBaseline,
        n_candidate: detection.nCandidate,
        baseline_pass_rate: detection.baselinePassRate,
        candidate_pass_rate: detection.candidatePassRate,
        baseline_mean_score: detection.baselineMeanScore,
        candidate_mean_score: detection.candidateMeanScore,
        baseline_std_dev: detection.baselineStdDev,
        candidate_std_dev: detection.candidateStdDev,
        observed_movement: detection.observedMovement,
      },
      limitations: detection.warnings,
      regression_detected: gateStatus === "FAIL" || newRegressions > 0 || criticalFailureCount > 0,
      summary,
      created_at: new Date().toISOString(),
    });

    const artifact = this.buildArtifact(gateResult, report);

    if (persist !== false) {
      await persistDecision(gateResult, report);
    }

    return { gateResult, report, artifact };
  }

  static buildArtifact(
    gateResult: RegressionGateResult,
    report: RegressionReport
  ): RegressionGateArtifact {
    const caseRegs = gateResult.case_matrix.filter((c) => c.classification === "NEW_REGRESSION").length;
    const critRegs = gateResult.findings.filter((f) => f.severity === "CRITICAL").length;

    return regressionGateArtifactSchema.parse({
      schema_version: CANONICAL_REGRESSION_SCHEMA_VERSION,
      status: gateResult.status,
      exit_code: GATE_EXIT_CODE[gateResult.status],
      gate_id: gateResult.gate_id,
      policy_id: gateResult.policy_id,
      baseline_id: gateResult.baseline_id,
      candidate_run_id: gateResult.candidate_run_id,
      critical_regressions: critRegs,
      case_regressions: caseRegs,
      metric_deltas: {
        pass_rate_delta: report.statistical_evidence.candidate_pass_rate - report.statistical_evidence.baseline_pass_rate,
        score_delta: report.statistical_evidence.candidate_mean_score - report.statistical_evidence.baseline_mean_score,
      },
      summary: gateResult.summary,
      timestamp: gateResult.created_at,
      reason_codes: gateResult.reason_codes,
      bindings: gateResult.bindings,
    });
  }
}
