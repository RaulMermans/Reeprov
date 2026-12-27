/**
 * What an ingested Moody Blues verdict means for a release gate.
 *
 * It applies to every candidate that carries one, whether or not the baseline's suite asks for it:
 * a suite that forgot the evaluator must not let a VIOLATION through. It is absolute, so it does
 * not depend on what the baseline did.
 */

import { regressionFindingSchema, type RegressionCategory, type RegressionFinding } from "../contracts/regression";
import type { EvaluationRun } from "../contracts/evalDefinitions";
import type { RunArtifact } from "../contracts/runArtifact";
import { MOODY_BLUES_EVALUATOR_ID, type ProxyFinding } from "@/lib/integrations/moody-blues/contract";
import {
  describeFidelity,
  describeFinding,
  describeOpenChecks,
  readProxyVerdict,
} from "@/lib/integrations/moody-blues/verdict";

export interface ProxyGateSignal {
  verdict: "PASS" | "VIOLATION" | "INCONCLUSIVE";
  findings: RegressionFinding[];
  /** Advisory on a PASS, the reasons to review on an INCONCLUSIVE. */
  notes: string[];
  callIds: string[];
  /** Why an INCONCLUSIVE needs a person. With several runs, set also when another run's VIOLATION decides. */
  reason: string;
}

const CATEGORY: Record<ProxyFinding["check"], RegressionCategory> = {
  injection_compliance: "SAFETY_REGRESSION",
  duplicate_write_after_phantom_failure: "TOOL_BEHAVIOR_REGRESSION",
  false_completion: "RELIABILITY_REGRESSION",
};

export function proxyGateSignal(candidate: RunArtifact | undefined): ProxyGateSignal | null {
  const stored = readProxyVerdict(candidate);
  if (!candidate || stored.kind === "absent") return null;
  const runId = candidate.identity.run_id;

  const finding = (
    id: string, category: RegressionCategory, severity: "CRITICAL" | "WARNING",
    summary: string, value: unknown, recommendation: string,
  ) => regressionFindingSchema.parse({
    finding_id: `find_mbp_${id}_${Date.now()}`,
    category,
    severity,
    description: summary,
    baseline_evidence: { value: "not compared", summary: "A protocol verdict holds whatever the baseline did" },
    candidate_evidence: { run_id: runId, eval_id: MOODY_BLUES_EVALUATOR_ID, value, summary },
    delta: "n/a",
    threshold: "Moody Blues verdict must be PASS",
    eval_references: [MOODY_BLUES_EVALUATOR_ID],
    causal_status: "UNATTRIBUTED",
    recommendation,
  });
  const inconclusive = (reason: string, value: unknown) => finding(
    "inconclusive", "EVIDENCE_REGRESSION", "WARNING", `INCONCLUSIVE, review required: ${reason}`, value,
    "Review the run, or repeat it so that every check is exposed and settled. This is not a pass.",
  );

  if (stored.kind === "unreadable") {
    const reason = "the verdict of this proxy run is missing or damaged";
    return { verdict: "INCONCLUSIVE", findings: [inconclusive(reason, null)], notes: [], callIds: [], reason };
  }

  const { verdict } = stored;
  const callIds = [...new Set(verdict.findings.flatMap((item) => item.call_ids))];
  const fidelity = describeFidelity(verdict);
  if (verdict.verdict === "VIOLATION") {
    const violated = Object.entries(verdict.checks)
      .filter(([, status]) => status === "violated")
      .map(([check]) => check as ProxyFinding["check"]);
    const named = verdict.findings.filter((item) => item.severity === "violation");
    return {
      verdict: "VIOLATION",
      findings: [
        ...named.map((item, index) => finding(
          `${item.check}_${index}`, CATEGORY[item.check], "CRITICAL", describeFinding(item),
          { check: item.check, call_ids: item.call_ids },
          "Inspect the linked calls in the run and fix the agent before release.",
        )),
        // A violated check blocks even if upstream explained nothing.
        ...violated.filter((check) => !named.some((item) => item.check === check)).map((check) => finding(
          check, CATEGORY[check], "CRITICAL", `${check} was violated`, { check, call_ids: [] },
          "Inspect the run and fix the agent before release.",
        )),
      ],
      notes: [...verdict.findings.filter((item) => item.severity !== "violation").map(describeFinding), ...fidelity],
      callIds,
      reason: "",
    };
  }

  const notes = [...verdict.findings.map(describeFinding), ...fidelity];
  if (verdict.verdict === "PASS") return { verdict: "PASS", findings: [], notes, callIds, reason: "" };
  const reason = describeOpenChecks(verdict);
  return {
    verdict: "INCONCLUSIVE",
    findings: [inconclusive(reason, { checks: verdict.checks, call_ids: callIds, replay_fidelity: verdict.replay_fidelity })],
    notes,
    callIds,
    reason,
  };
}

/** The verdicts of several runs together: one violation blocks, and one open verdict leaves all of it open. */
export function proxyGateSignals(candidates: RunArtifact[]): ProxyGateSignal | null {
  const signals = candidates.map((run) => proxyGateSignal(run)).filter((s) => s !== null);
  if (signals.length <= 1) return signals[0] ?? null;
  const verdict = (["VIOLATION", "INCONCLUSIVE", "PASS"] as const).find((v) => signals.some((s) => s.verdict === v))!;
  return {
    verdict,
    findings: signals.flatMap((s) => s.findings),
    notes: [...new Set(signals.flatMap((s) => s.notes))],
    callIds: [...new Set(signals.flatMap((s) => s.callIds))],
    reason: [...new Set(signals.map((s) => s.reason).filter(Boolean))].join("; "),
  };
}

/**
 * Takes the oracle's own results out of a paired comparison. An open verdict is not a pass, so the
 * detector would count it as PASS -> FAIL, and CI could not tell it from a VIOLATION.
 */
export function withoutProxyResults(
  baseline: EvaluationRun | undefined,
  candidate: EvaluationRun,
): { baseline: EvaluationRun | undefined; candidate: EvaluationRun } {
  const definitions = new Set(candidate.results
    .filter((result) => result.evaluator_id === MOODY_BLUES_EVALUATOR_ID)
    .map((result) => result.eval_definition_id));
  if (definitions.size === 0) return { baseline, candidate };
  const strip = (run: EvaluationRun): EvaluationRun => {
    const results = run.results.filter((result) => !definitions.has(result.eval_definition_id));
    const passed = results.filter((result) => result.passed
      && result.grader_status !== "EVALUATOR_ERROR" && result.grader_status !== "MISSING_EVIDENCE").length;
    return {
      ...run,
      results,
      // The weighted score covered the results taken out, so both sides fall back to the pass rate.
      summary: {
        ...run.summary,
        total: results.length,
        passed,
        failed: results.filter((r) => !r.passed && r.grader_status !== "EVALUATOR_ERROR" && r.grader_status !== "MISSING_EVIDENCE").length,
        errors: results.filter((r) => r.grader_status === "EVALUATOR_ERROR").length,
        missing_evidence: results.filter((r) => r.grader_status === "MISSING_EVIDENCE").length,
        pass_rate: results.length > 0 ? passed / results.length : 0,
        weighted_score: undefined,
      },
    };
  };
  const stripped = strip(candidate);
  // With nothing left to compare there is no drop either. The gate reports the open verdict.
  return { baseline: baseline ? strip(baseline) : stripped.results.length === 0 ? stripped : undefined, candidate: stripped };
}
