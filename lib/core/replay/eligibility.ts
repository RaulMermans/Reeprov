/**
 * What can be replayed or restored from a recorded run, and why not.
 * The answer rests on stored evidence. No host code runs here.
 */

import type { RunArtifact } from "../contracts/runArtifact";
import { assessCheckpoint, type CheckpointAssessment, type VerifiedResume } from "../fork/restorability";
import type { ReplayPlan } from "./contracts";
import { buildReplayPlan } from "./planner";

export interface ReplayEligibility {
  run_id: string;
  run_status: RunArtifact["execution"]["status"];
  /**
   * STRICT: every recorded call can be verified exactly.
   * PARTIAL: possible with --allow-partial only, because sensitive values were removed.
   * UNSUPPORTED: `reasons` says what is missing.
   */
  host_replay: "STRICT" | "PARTIAL" | "UNSUPPORTED";
  reasons: string[];
  /** Facts that limit what a replay can show, without preventing it. */
  limitations: string[];
  /** Checkpoints whose state is valid. A host must still prove that it can resume from them. */
  replay_from: string[];
  checkpoints: CheckpointAssessment[];
  plan: ReplayPlan;
}

export async function assessReplay(source: RunArtifact, verifiedResumes: VerifiedResume[] = []): Promise<ReplayEligibility> {
  const plan = await buildReplayPlan(source, { mode: "VALIDATION_ONLY" });
  const checkpoints = source.checkpoints.map((c) => assessCheckpoint(source, c, { verifiedResumes }));
  const replayFrom = checkpoints.filter((c) => c.state_valid).map((c) => c.checkpoint_id);
  const reasons = [
    ...plan.missing_evidence,
    ...plan.unsupported_features,
    ...(replayFrom.length === 0 ? ["No registered checkpoint with valid state: a host has nothing to start from."] : []),
  ];
  const uncertain = source.boundaries.filter((b) => b.status === "interrupted" && b.side_effect_class !== "read_only");
  return {
    run_id: source.identity.run_id,
    run_status: source.execution.status,
    host_replay: reasons.length > 0 ? "UNSUPPORTED" : plan.partial_evidence.length > 0 ? "PARTIAL" : "STRICT",
    reasons,
    limitations: [
      ...plan.partial_evidence,
      ...(["completed", "failed", "degraded"].includes(source.execution.status) ? [] : [`The run is "${source.execution.status}": a replay ends where the recording stops.`]),
      ...uncertain.map((b) => `Whether '${b.name}' took effect is unknown: the call broke off.`),
    ],
    replay_from: replayFrom,
    checkpoints,
    plan,
  };
}
