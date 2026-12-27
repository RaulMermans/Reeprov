/**
 * What is known about a piece of evidence, as separate answers.
 *
 * "Verified" alone hides which question was answered. A signed result can be
 * wrong, an unsigned one can be right, and a consistent one can be neither
 * attributed nor checked. So nothing here is combined into one flag, and no
 * answer is raised by another. `docs/security/evidence-trust-model.md` explains
 * the terms.
 */

import { readPublicKey, resultDigest, verifyEnvelope } from "../attestation/envelope";
import type { ResultAttribution } from "../attestation/attribution";
import type { RevocationReason, RunnerKey } from "../attestation/registry";
import type { RunArtifact } from "../contracts/runArtifact";
import type { ReplayResult } from "../replay/contracts";

/** Whose statement it is. */
export type EvidenceSource =
  | "AGENT_REPORTED"
  | "RECORDED_OBSERVATION"
  | "RUNNER_REPORTED"
  | "EXTERNAL_ASSERTION"
  | "SERVER_DERIVED";

/** Whether the server compared it with the recording it is about. */
export type ConsistencyCheck = "CONSISTENT_WITH_RECORDING" | "NOT_APPLICABLE";

export interface AttributionView {
  status: "SIGNED" | "UNSIGNED" | "SIGNATURE_NO_LONGER_VALID" | "NOT_APPLICABLE";
  runner_name?: string;
  key_id?: string;
  verified_at?: string;
  submitted_by?: "OWNER" | "RUNNER";
  /** Later news about the key. The signature was valid when it was checked. */
  key_revoked?: { at: string; reason: RevocationReason };
  stored_content?: "AS_SIGNED" | "CHANGED_BY_REDACTION";
  note?: string;
}

/** Whether anyone but the producer checked the outcome itself. */
export type OutcomeCheck = "SERVER_EVALUATED" | "EXTERNALLY_ASSERTED" | "NOT_CHECKED";

export interface EvidenceTrust {
  source: EvidenceSource;
  consistency: ConsistencyCheck;
  attribution: AttributionView;
  outcome_check: OutcomeCheck;
}

const BEFORE_SIGNING = "Stored before results could be signed, or outside the upload API.";

/** `content` is the stored result; omit it when later changes to the record are expected, as with a fork's run. */
export function viewAttribution(attribution: ResultAttribution | undefined, keys: readonly RunnerKey[], content?: unknown): AttributionView {
  if (!attribution) return { status: "UNSIGNED", note: BEFORE_SIGNING };
  if (attribution.status === "UNSIGNED") return { status: "UNSIGNED", submitted_by: attribution.submitted_by.role };
  const { signed } = attribution;
  const key = keys.find((k) => k.key_id === signed.envelope.key_id);
  const view: AttributionView = {
    status: "SIGNED",
    runner_name: attribution.runner_name,
    key_id: signed.envelope.key_id,
    verified_at: attribution.verified_at,
    submitted_by: attribution.submitted_by.role,
    stored_content: attribution.stored_content,
    ...(key?.revoked_at && key.revocation_reason ? { key_revoked: { at: key.revoked_at, reason: key.revocation_reason } } : {}),
  };
  let intact: boolean;
  try {
    intact = verifyEnvelope(signed, readPublicKey(key?.public_key ?? attribution.public_key));
  } catch {
    intact = false;
  }
  if (intact && content !== undefined && attribution.stored_content === "AS_SIGNED") intact = resultDigest(content) === signed.envelope.result_digest;
  return intact ? view : { ...view, status: "SIGNATURE_NO_LONGER_VALID", note: "The stored result is not what was signed." };
}

export function replayTrust(replay: ReplayResult, keys: readonly RunnerKey[]): EvidenceTrust {
  const { attribution, ...content } = replay;
  if (replay.host_execution?.kind === "RECORDED_SELF_CHECK" && !attribution) {
    // Computed by the server from the recording. No host code ran.
    return { source: "SERVER_DERIVED", consistency: "CONSISTENT_WITH_RECORDING", attribution: { status: "NOT_APPLICABLE" }, outcome_check: "NOT_CHECKED" };
  }
  return {
    source: "RUNNER_REPORTED",
    consistency: "CONSISTENT_WITH_RECORDING",
    attribution: viewAttribution(attribution, keys, content),
    outcome_check: "NOT_CHECKED",
  };
}

/** What a run's own record is. Only a fork is produced by a runner. */
export function runTrust(run: RunArtifact, keys: readonly RunnerKey[], evaluatedByServer: boolean): EvidenceTrust {
  const external = (run.evidence?.verification_events ?? []).some((e) => e.origin === "externally_observed" && e.authority === "asserted");
  const outcome_check: OutcomeCheck = evaluatedByServer ? "SERVER_EVALUATED" : external ? "EXTERNALLY_ASSERTED" : "NOT_CHECKED";
  if (run.provenance.metadata?.["fork"]) {
    return { source: "RUNNER_REPORTED", consistency: "CONSISTENT_WITH_RECORDING", attribution: viewAttribution(run.provenance.attribution, keys), outcome_check };
  }
  const source: EvidenceSource = external ? "EXTERNAL_ASSERTION" : run.boundaries.length > 0 ? "RECORDED_OBSERVATION" : "AGENT_REPORTED";
  return { source, consistency: "NOT_APPLICABLE", attribution: { status: "NOT_APPLICABLE" }, outcome_check };
}
