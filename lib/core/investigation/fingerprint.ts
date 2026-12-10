import { createHash } from "node:crypto";
import type { RunArtifact } from "../contracts/runArtifact";

export function evidenceFingerprint(artifact: {
  identity: { run_id: string };
  execution: { status: string; started_at: string; completed_at?: string };
  trajectory?: unknown[];
  provenance?: { metadata?: Record<string, unknown> };
}): string {
  const completeness = artifact.provenance?.metadata?.["execution_completeness"];
  const payload = JSON.stringify({
    run_id: artifact.identity.run_id,
    status: artifact.execution.status,
    started_at: artifact.execution.started_at,
    completed_at: artifact.execution.completed_at ?? "",
    steps: Array.isArray(artifact.trajectory) ? artifact.trajectory.length : 0,
    completeness: completeness ?? "",
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 32);
}

export function fingerprintCanonical(artifact: RunArtifact): string {
  return evidenceFingerprint(artifact);
}
