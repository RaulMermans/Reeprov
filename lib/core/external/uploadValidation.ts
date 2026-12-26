/**
 * Server-side checks of results that a host runner uploads.
 *
 * The server runs no host code. It compares what the runner says with the
 * stored recording and refuses a result that contradicts it. That makes a
 * result consistent, not authentic: nothing here proves who produced it.
 */

import type { CheckpointReference, ResumeAdapterIdentity } from "../contracts/lineage";
import type { ExecutionBoundary } from "../contracts/replay";
import type { RunArtifact } from "../contracts/runArtifact";
import { hashPayload } from "../capture/hashing";
import { assessCheckpoint, sameAdapter } from "../fork/restorability";
import type { ReplayResult } from "../replay/contracts";
import { responseWasRedacted } from "../replay/resolver";

export type ForkCallDisposition = "RECORDED_REUSED" | "OVERRIDDEN" | "BLOCKED_SIMULATED" | "CANDIDATE_EXECUTED";

export interface ResumeProof {
  checkpoint_id: string;
  checkpoint_cursor: number;
  resume_step_index: number;
  resume_step_id?: string;
  first_executed_step_index: number | null;
  executed_step_indices: number[];
  prefix_steps_executed: number;
  parent_prefix_boundary_ids: string[];
  restored_state_hash: string;
  mutated_state_hash: string;
}

const inSequence = (run: RunArtifact): ExecutionBoundary[] =>
  [...run.boundaries].sort((a, b) => (a.sequence_index ?? 0) - (b.sequence_index ?? 0));

const inputHash = (b: ExecutionBoundary) => b.content_hashes?.input_hash ?? b.input.hash;
const responseHash = (b: ExecutionBoundary) => hashPayload([b.content_hashes?.output_hash ?? b.output?.hash, b.error?.message, b.error?.code]);

/** Checks an uploaded host fork against its parent. */
export function validateUploadedFork(
  parent: RunArtifact,
  child: RunArtifact,
): { ok: true; checkpoint: CheckpointReference } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const checkpointId = child.lineage?.fork_checkpoint_id;
  const checkpoint = parent.checkpoints.find((c) => c.checkpoint_id === checkpointId);
  const fork = child.provenance.metadata?.["fork"] as
    | { adapter?: ResumeAdapterIdentity; resumed?: boolean; status?: string; resume_proof?: ResumeProof }
    | undefined;
  if (child.lineage?.parent_run_id !== parent.identity.run_id) errors.push("LINEAGE_MISMATCH: child parent_run_id does not match.");
  if (child.identity.project_id !== parent.identity.project_id) errors.push("PROJECT_MISMATCH: fork must stay in the parent's project.");
  if (!checkpoint) errors.push(`CHECKPOINT_NOT_FOUND: '${checkpointId}' is not a checkpoint of the parent.`);
  if (checkpoint) {
    const assessment = assessCheckpoint(parent, checkpoint);
    if (!assessment.state_valid) errors.push(...assessment.reasons);
    if (!fork?.adapter || fork.adapter.adapter_id !== checkpoint.resume_adapter?.adapter_id || fork.adapter.adapter_version !== checkpoint.resume_adapter?.adapter_version) {
      errors.push("INCOMPATIBLE_HOST_ADAPTER: fork adapter does not match the checkpoint's resume adapter.");
    }
    const proof = fork?.resume_proof;
    if (!proof) errors.push("RESUME_PROOF_MISSING: child does not carry a resume proof.");
    else {
      if (proof.checkpoint_cursor !== (checkpoint.boundary_cursor ?? 0)) errors.push("RESUME_PROOF_INVALID: cursor differs from checkpoint.");
      if (proof.resume_step_index !== (checkpoint.resume_step_index ?? 0) || proof.first_executed_step_index !== proof.resume_step_index) {
        errors.push("RESUME_PROOF_INVALID: execution did not start at the checkpoint's resume step.");
      }
      if (proof.prefix_steps_executed !== 0) errors.push("RESUME_PROOF_INVALID: prefix steps were re-executed.");
      if (proof.restored_state_hash !== checkpoint.state_hash) errors.push("RESUME_PROOF_INVALID: restored state hash differs from checkpoint.");
    }
  }
  const prefix = new Set(
    inSequence(parent)
      .slice(0, checkpoint?.boundary_cursor ?? 0)
      .map((b) => b.boundary_id),
  );
  if (child.boundaries.some((b) => prefix.has(b.boundary_id))) errors.push("PREFIX_DUPLICATED: child contains parent prefix boundaries.");
  const suffix = inSequence(parent).slice(checkpoint?.boundary_cursor ?? 0);
  for (const b of child.boundaries) {
    const disposition = (b.metadata?.["fork_disposition"] ?? "") as ForkCallDisposition | "";
    if (b.side_effect_class !== "read_only" && !["RECORDED_REUSED", "OVERRIDDEN", "BLOCKED_SIMULATED"].includes(disposition)) {
      errors.push(`LIVE_SIDE_EFFECT: child reports that '${b.name}' was executed.`);
    }
    if (disposition === "RECORDED_REUSED" && !suffix.some((p) => p.name === b.name && inputHash(p) === inputHash(b) && responseHash(p) === responseHash(b))) {
      errors.push(`REUSED_CALL_NOT_RECORDED: '${b.name}' is reported as reused, but the parent has no such call and response after the checkpoint.`);
    }
  }
  return errors.length === 0 && checkpoint ? { ok: true, checkpoint } : { ok: false, errors };
}

/** Reasons why a replay result contradicts itself or the recording it is about. */
export function replayClaimErrors(replay: ReplayResult, source: RunArtifact): string[] {
  const runId = source.identity.run_id;
  const errors: string[] = [];
  const claimed = replay.boundary_matches ?? [];
  const host = replay.host_execution;
  if (replay.source_run_id !== runId || replay.replay_of !== runId) errors.push("SOURCE_MISMATCH: replay does not reference this run.");
  if (!host) errors.push("HOST_EXECUTION_MISSING: replay must state what executed.");
  if (host?.kind === "HOST_REEXECUTED" && !host.adapter) errors.push("ADAPTER_MISSING: host re-execution must name its adapter.");

  // Whatever the verdict, a claimed call must be a recorded call.
  const recorded = inSequence(source);
  const byId = new Map(recorded.map((b) => [b.boundary_id, b]));
  for (const match of claimed) {
    const boundary = byId.get(match.boundary_id);
    if (!boundary || (boundary.sequence_index ?? 0) !== match.sequence_index || boundary.name !== match.name || boundary.boundary_type !== match.boundary_type) {
      errors.push(`UNKNOWN_BOUNDARY: '${match.name}' (${match.boundary_id}, sequence ${match.sequence_index}) is not in the recording.`);
    } else {
      if (match.input_verification === "FULL" && (boundary.input.redaction_status !== "none" || boundary.input.availability === "HASH_ONLY")) {
        errors.push(`INCONSISTENT_CLAIM: the recorded input of '${match.name}' was redacted, so it cannot be fully verified.`);
      }
      if (match.output_verification !== "PARTIAL" && responseWasRedacted(boundary) && replay.verification === "VERIFIED") {
        errors.push(`INCONSISTENT_CLAIM: the recorded response of '${match.name}' was redacted, so it cannot be fully verified.`);
      }
    }
  }
  if (replay.boundaries_substituted !== claimed.length && host?.kind === "HOST_REEXECUTED") {
    errors.push("INCONSISTENT_CLAIM: boundaries_substituted differs from the listed calls.");
  }

  if (replay.verification === "VERIFIED" || replay.verification === "PARTIALLY_VERIFIED" || replay.status === "MATCHED") {
    if (replay.status !== "MATCHED" || replay.divergences.length > 0) errors.push("INCONSISTENT_CLAIM: a verified replay is MATCHED and has no divergences.");
    if (!["completed", "failed", "degraded"].includes(source.execution.status)) errors.push("RECORDING_INCOMPLETE: the recorded run did not finish, so nothing can match its end.");
    if (host?.kind !== "HOST_REEXECUTED") errors.push("INCONSISTENT_CLAIM: only host re-execution can match a run.");
    const checkpoint = source.checkpoints.find((c) => c.checkpoint_id === host?.checkpoint_id);
    if (!checkpoint) errors.push(`CHECKPOINT_NOT_FOUND: '${host?.checkpoint_id ?? ""}' is not a checkpoint of this run.`);
    else {
      if (!assessCheckpoint(source, checkpoint).state_valid) errors.push(`CHECKPOINT_NOT_RESTORABLE: '${checkpoint.checkpoint_id}' has no valid state to replay from.`);
      if (!sameAdapter(host?.adapter, checkpoint.resume_adapter)) errors.push("INCOMPATIBLE_HOST_ADAPTER: the replay's adapter is not the one that registered the checkpoint.");
      const expected = recorded.slice(checkpoint.boundary_cursor ?? 0).map((b) => b.boundary_id);
      if (hashPayload(expected) !== hashPayload(claimed.map((m) => m.boundary_id))) {
        errors.push(`INCOMPLETE_REPLAY: a matched replay answers each of the ${expected.length} calls recorded after '${checkpoint.checkpoint_id}' once, in order.`);
      }
      const checks = new Map((replay.state_checks ?? []).map((check) => [check.checkpoint_id, check]));
      for (const later of source.checkpoints) {
        if (later.capture_kind !== "REGISTERED" || later.position !== "AFTER_STEP" || !later.state_hash) continue;
        if (later.host_step_index === undefined || later.host_step_index < (checkpoint.resume_step_index ?? 0)) continue;
        const check = checks.get(later.checkpoint_id);
        if (check?.status !== "MATCHED" || check.expected_hash !== later.state_hash || check.actual_hash !== later.state_hash) {
          errors.push(`STATE_UNVERIFIED: the state at checkpoint '${later.checkpoint_id}' is not shown to match.`);
        }
      }
    }
    const payload = source.evidence?.final_outcome?.payload;
    const output = replay.output_check;
    if (output?.status === "MATCHED" && (payload === undefined || output.recorded_hash !== hashPayload(payload) || output.replayed_hash !== output.recorded_hash)) {
      errors.push("OUTPUT_UNVERIFIED: the output hashes do not match the recorded output.");
    }
    if (output?.status === "MISMATCHED") errors.push("INCONSISTENT_CLAIM: a matched replay cannot have a different output.");
  }
  if (replay.verification === "VERIFIED") {
    if (claimed.some((m) => m.input_verification !== "FULL" || m.output_verification === "PARTIAL")) errors.push("INCONSISTENT_CLAIM: VERIFIED requires full verification of every call.");
    if (replay.output_check?.status !== "MATCHED") errors.push("INCONSISTENT_CLAIM: VERIFIED requires a matched output.");
    if ((host?.input_mutations ?? []).length > 0) errors.push("INCONSISTENT_CLAIM: a replay with a changed start state does not verify the recording.");
  }
  return errors;
}
