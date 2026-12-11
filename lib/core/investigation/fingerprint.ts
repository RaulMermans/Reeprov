import { createHash } from "node:crypto";
import type { RunArtifact } from "../contracts/runArtifact";
import { hashPayload } from "../capture/hashing";

/** Fingerprint algorithm version. v1 hashed timestamps + trajectory length only. */
export const EVIDENCE_FINGERPRINT_VERSION = 2;

function v1Payload(artifact: {
  identity: { run_id: string };
  execution: { status: string; started_at: string; completed_at?: string };
  trajectory?: unknown[];
  provenance?: { metadata?: Record<string, unknown> };
}): string {
  const completeness = artifact.provenance?.metadata?.["execution_completeness"];
  return JSON.stringify({
    run_id: artifact.identity.run_id,
    status: artifact.execution.status,
    started_at: artifact.execution.started_at,
    completed_at: artifact.execution.completed_at ?? "",
    steps: Array.isArray(artifact.trajectory) ? artifact.trajectory.length : 0,
    completeness: completeness ?? "",
  });
}

/** @deprecated length+timestamp hash; kept to interpret Sprint 17 stored fingerprints. */
export function evidenceFingerprintV1(artifact: {
  identity: { run_id: string };
  execution: { status: string; started_at: string; completed_at?: string };
  trajectory?: unknown[];
  provenance?: { metadata?: Record<string, unknown> };
}): string {
  return createHash("sha256").update(v1Payload(artifact)).digest("hex").slice(0, 32);
}

function stepDigest(step: Record<string, unknown>): unknown {
  return {
    step_id: step.step_id,
    step_index: step.step_index,
    step_type: step.step_type,
    name: step.name,
    status: step.status,
    input: step.input ?? null,
    output: step.output ?? null,
    error: step.error ?? null,
  };
}

function boundaryDigest(b: Record<string, unknown>): unknown {
  return {
    boundary_id: b.boundary_id,
    sequence_index: b.sequence_index,
    boundary_type: b.boundary_type,
    name: b.name,
    input: b.input ?? null,
    output: b.output ?? null,
    status: b.status,
  };
}

/**
 * Content fingerprint: trajectory/boundary payloads, not timestamps or length alone.
 */
export function evidenceFingerprint(artifact: RunArtifact | {
  identity: { run_id: string };
  execution: { status: string; started_at: string; completed_at?: string };
  trajectory?: unknown[];
  boundaries?: unknown[];
  provenance?: { metadata?: Record<string, unknown>; redaction_verified?: boolean };
}): string {
  const completeness = artifact.provenance?.metadata?.["execution_completeness"];
  const redacted = Boolean(
    (artifact.provenance as { redaction_verified?: boolean } | undefined)?.redaction_verified
    || artifact.provenance?.metadata?.["redacted"],
  );
  const payload = {
    v: EVIDENCE_FINGERPRINT_VERSION,
    run_id: artifact.identity.run_id,
    status: artifact.execution.status,
    completeness: completeness ?? "",
    redacted,
    trajectory: Array.isArray(artifact.trajectory)
      ? artifact.trajectory.map((s) => stepDigest(s as Record<string, unknown>))
      : [],
    boundaries: Array.isArray((artifact as { boundaries?: unknown[] }).boundaries)
      ? (artifact as { boundaries: unknown[] }).boundaries.map((b) => boundaryDigest(b as Record<string, unknown>))
      : [],
  };
  return `v${EVIDENCE_FINGERPRINT_VERSION}:${hashPayload(payload)}`;
}

export function fingerprintCanonical(artifact: RunArtifact): string {
  return evidenceFingerprint(artifact);
}

export function fingerprintAlgo(stored: string | undefined): "v1" | "v2" | "unknown" {
  if (!stored) return "unknown";
  if (stored.startsWith("v2:")) return "v2";
  return "v1";
}

export function fingerprintsMatch(stored: string | undefined, current: string | undefined, artifact?: RunArtifact): boolean {
  if (!stored || !current) return false;
  if (stored === current) return true;
  if (fingerprintAlgo(stored) === "v1" && artifact) {
    return stored === evidenceFingerprintV1(artifact);
  }
  return false;
}
