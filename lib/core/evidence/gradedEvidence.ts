/**
 * Identifies everything in a run that a grader or a gate can read.
 *
 * `baselineFingerprint` (attestation) covers what a replay starts from. A grader
 * also reads steps, outcomes, external verdicts, cost and time. Results of
 * Reeprov's own evaluations are left out: grading a run must not change it.
 */

import type { RunArtifact } from "../contracts/runArtifact";
import { baselineFingerprint } from "../attestation/envelope";
import { hashPayload } from "../capture/hashing";

const FINISHED = new Set<RunArtifact["execution"]["status"]>(["completed", "failed", "degraded", "cancelled", "timed_out"]);
/** An agent that died never reports an end. */
export const isFinished = (run: RunArtifact): boolean => FINISHED.has(run.execution.status);

export function gradedEvidenceFingerprint(run: RunArtifact): string {
  const { evidence, observability } = run;
  return hashPayload({
    recording: baselineFingerprint(run),
    trajectory: run.trajectory,
    tools: run.tools, models: run.models, retrieval: run.retrieval, memory: run.memory, context: run.context, state: run.state,
    artifacts: run.artifacts, handoffs: run.handoffs ?? [], external_calls: run.external_calls,
    configuration: run.configuration_snapshot?.config_hash ?? null,
    lineage: run.lineage,
    safety: run.safety,
    reported_evals: run.evals.filter((e) => !e.evaluation_run_id),
    evidence: evidence && { ...evidence, verification_events: evidence.verification_events.filter((e) => !e.metadata?.["evaluation_run_id"]) },
    cost_usd: observability.total_cost_usd ?? null,
    duration_ms: observability.total_duration_ms ?? null,
  });
}
