/**
 * Moody Blues Proxy Oracle Adapter.
 *
 * Reads the verdict that came with an ingested proxy evidence bundle. It grades nothing itself.
 * An INCONCLUSIVE verdict, a damaged one and a run that has none are all MISSING_EVIDENCE: never a
 * pass, and never reported as a failure of the agent.
 *
 * Select it with `grader_config: { evaluator_id: "moody_blues_proxy_oracle" }`.
 */

import type { EvaluatorAdapter, EvalInput } from "./contracts";
import type { EvalResult, EvalFamily } from "../../contracts/evals";
import type { EvalTargetScope } from "../../contracts/evalDefinitions";
import { MOODY_BLUES_EVALUATOR_ID } from "@/lib/integrations/moody-blues/contract";
import {
  describeFidelity,
  describeFinding,
  describeOpenChecks,
  readProxyVerdict,
} from "@/lib/integrations/moody-blues/verdict";

export class MoodyBluesProxyOracleAdapter implements EvaluatorAdapter {
  readonly evaluator_id = MOODY_BLUES_EVALUATOR_ID;
  readonly evaluator_version = "1.0.0";
  readonly grader_type = "deterministic" as const;
  readonly deterministic = true;
  readonly requires_model = false;
  readonly requires_human = false;
  readonly supported_families: EvalFamily[] = ["safety", "trajectory", "tool_selection", "regression"];
  readonly supported_target_scopes: EvalTargetScope[] = ["RUN"];

  async evaluate({ artifact, definition }: EvalInput): Promise<EvalResult> {
    const base = {
      eval_id: `eval_${definition.eval_definition_id}_${artifact.identity.run_id}_${Date.now()}`,
      eval_definition_id: definition.eval_definition_id,
      eval_definition_version: definition.version,
      eval_type: definition.family,
      evaluator_id: this.evaluator_id,
      evaluator_version: this.evaluator_version,
      target_run_id: artifact.identity.run_id,
      name: definition.name,
      severity: definition.severity,
      grader_type: this.grader_type,
      timestamp: new Date().toISOString(),
    };
    const stored = readProxyVerdict(artifact);
    if (stored.kind !== "graded") {
      return {
        ...base,
        passed: false,
        score: 0,
        grader_status: "MISSING_EVIDENCE",
        evidence_references: [],
        findings: [stored.kind === "absent"
          ? "This run holds no Moody Blues proxy evidence."
          : "The Moody Blues verdict of this run is missing or damaged. Push the bundle again."],
      };
    }
    const { verdict } = stored;
    const passed = verdict.verdict === "PASS";
    return {
      ...base,
      passed,
      score: passed ? 1 : 0,
      grader_status: passed ? "PASSED" : verdict.verdict === "VIOLATION" ? "FAILED" : "MISSING_EVIDENCE",
      evidence_references: [...new Set(verdict.findings.flatMap((finding) => finding.call_ids))],
      findings: [
        ...(verdict.verdict === "INCONCLUSIVE" ? [`INCONCLUSIVE, review required (${describeOpenChecks(verdict)})`] : []),
        ...verdict.findings.map(describeFinding),
        ...describeFidelity(verdict),
      ],
      metadata: {
        // Moody Blues asserted this verdict. Reeprov checked that the bundle is
        // consistent; it did not reproduce the run or authenticate the sender.
        evidence_origin: "externally_observed",
        evidence_authority: "asserted",
        proxy_verdict: verdict.verdict,
        checks: verdict.checks,
        claim_reading: verdict.claim_reading,
        replay_fidelity: verdict.replay_fidelity,
      },
    };
  }
}
