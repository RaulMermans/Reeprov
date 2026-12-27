/** One run's reliability information, without recorded content. */

import { getRunStore } from "@/lib/db/getStores";
import { MOODY_BLUES_EVALUATOR_ID } from "@/lib/integrations/moody-blues/contract";
import { EvidenceCorruptError } from "@/lib/storage/fileKey";
import { listRunnerKeys } from "../attestation/registry";
import { getCanonicalRun } from "../capture/persistence";
import type { EvalResult } from "../contracts/evals";
import type { RunArtifact } from "../contracts/runArtifact";
import { GATE_EXIT_CODE, type RegressionGateResult } from "../contracts/regression";
import { isFinished } from "../evidence/gradedEvidence";
import { listEvaluationRuns } from "../evals/persistence";
import { getChildren } from "../fork/lineage";
import { verifiedResumesFrom } from "../fork/restorability";
import { listRegressionGateResults } from "../regression/persistence";
import { assessReplay } from "../replay/eligibility";
import { listReplaysForRun } from "../replay/persistence";
import { replayTrust, runTrust } from "./evidenceTrust";

/** Whose word an eval result is. An evaluator that only reads somebody else's verdict makes it no more than that. */
const evalSource = (e: EvalResult, run: RunArtifact) => {
  if (e.evaluation_run_id) return e.evaluator_id === MOODY_BLUES_EVALUATOR_ID ? "EXTERNAL_ASSERTION" as const : "SERVER_DERIVED" as const;
  return run.evidence?.verification_events.some((v) => v.origin === "externally_observed") ? "EXTERNAL_ASSERTION" as const : "AGENT_REPORTED" as const;
};

export async function runReliability(runId: string) {
  let run: RunArtifact | null;
  try {
    run = await getCanonicalRun(runId);
  } catch (error) {
    if (!(error instanceof EvidenceCorruptError)) throw error;
    // The damage is the finding. Nothing derived from this run may be shown as if it held.
    const saved = await getRunStore().getRun(runId).catch(() => null);
    return {
      run_id: runId, project_id: saved?.runRecord.project_id, status: saved?.runRecord.status,
      evidence: { state: "DAMAGED" as const, usable: false, code: error.error },
    };
  }
  if (!run) return null;

  const projectId = run.identity.project_id;
  const [saved, keys, replays, children, evaluations, gates] = await Promise.all([
    getRunStore().getRun(runId), listRunnerKeys(projectId), listReplaysForRun(runId), getChildren(runId), listEvaluationRuns(), listRegressionGateResults(),
  ]);
  const graded = evaluations.filter((e) => e.target_run_ids.includes(runId));
  const gradedChildren = new Set(evaluations.flatMap((e) => e.target_run_ids));
  const eligibility = await assessReplay(run, verifiedResumesFrom(children));
  const finished = isFinished(run);
  return {
    run_id: runId,
    project_id: projectId,
    workflow_id: run.identity.workflow_id,
    status: run.execution.status,
    started_at: run.execution.started_at,
    completed_at: run.execution.completed_at,
    evidence: {
      // An agent that died never reports an end. Its evidence is kept and stays marked as open.
      state: finished ? "FINISHED" as const : "UNFINISHED" as const,
      usable: true,
      last_evidence_at: lastEvidenceAt(run),
      last_stored_at: saved?.updatedAt,
      events: run.trajectory.length,
      boundaries: run.boundaries.length,
      checkpoints: run.checkpoints.length,
      trust: runTrust(run, keys, graded.length > 0),
    },
    recorded_evals: run.evals.map((e) => ({
      eval_id: e.eval_id, name: e.name, passed: e.passed, severity: e.severity, score: e.score,
      source: evalSource(e, run),
    })),
    evaluations: graded.map((e) => ({
      evaluation_run_id: e.evaluation_run_id, suite_id: e.suite_id, suite_version: e.suite_version,
      dataset_id: e.dataset_id, dataset_version: e.dataset_version, case_id: e.inputs?.runs.find((r) => r.run_id === runId)?.case_id,
      status: e.status, verdict: e.summary.suite_verdict, pass_rate: e.summary.pass_rate, source: "SERVER_DERIVED" as const,
    })),
    replay: { host_replay: eligibility.host_replay, replay_from: eligibility.replay_from },
    replays: replays.map((r) => ({
      replay_id: r.replay_id, status: r.status, verification: r.verification, completed_at: r.completed_at,
      divergences: r.divergences.length, trust: replayTrust(r, keys),
    })),
    forks: children.map((c) => ({
      run_id: c.identity.run_id, status: c.execution.status, checkpoint_id: c.lineage?.fork_checkpoint_id,
      trust: runTrust(c, keys, gradedChildren.has(c.identity.run_id)),
    })),
    gates: gates.filter((g) => judged(g, runId)).map((g) => ({
      gate_id: g.gate_id, baseline_id: g.baseline_id, status: g.status, created_at: g.created_at,
      exit_code: GATE_EXIT_CODE[g.status], reason_codes: g.reason_codes, policy_id: g.policy_id, policy_version: g.policy_version,
      suite: g.bindings && { suite_id: g.bindings.suite.suite_id, version: g.bindings.suite.version },
      dataset: g.bindings?.dataset && { dataset_id: g.bindings.dataset.dataset_id, version: g.bindings.dataset.version },
      candidate_ref: g.bindings?.candidate_ref, evaluation_run_id: g.bindings?.candidate.evaluation_run_id,
      critical_failures: g.critical_failure_count, new_regressions: g.new_regression_count, source: "SERVER_DERIVED" as const,
    })),
  };
}

const judged = (gate: RegressionGateResult, runId: string): boolean =>
  gate.candidate_run_id === runId || (gate.bindings?.candidate.runs.some((r) => r.run_id === runId) ?? false);

function lastEvidenceAt(run: RunArtifact): string {
  const times = [
    run.execution.started_at,
    ...run.trajectory.map((s) => s.completed_at ?? s.started_at),
    ...run.boundaries.map((b) => b.completed_at ?? b.timestamp),
    ...run.checkpoints.map((c) => c.created_at),
  ];
  return times.reduce<string>((latest, at) => (at && Date.parse(at) > Date.parse(latest) ? at : latest), run.execution.started_at);
}
