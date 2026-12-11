import { describe, expect, it } from "vitest";
import { evidenceFingerprint, evidenceFingerprintV1, fingerprintsMatch } from "@/lib/core/investigation/fingerprint";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";

function artifact(overrides: Record<string, unknown> = {}): RunArtifact {
  return ({
    schema_version: "1.0.0-alpha",
    identity: { run_id: "r1", project_id: "p", workflow_id: "w", created_at: "2026-01-01T00:00:00.000Z" },
    execution: { status: "completed", started_at: "2026-01-01T00:00:00.000Z", completed_at: "2026-01-01T00:00:01.000Z", summary: "" },
    provenance: { capture_method: "imported_fixture" },
    trajectory: [{
      step_id: "s1",
      step_index: 0,
      step_type: "tool_call",
      name: "lookup",
      started_at: "2026-01-01T00:00:00.000Z",
      status: "completed",
      input: { q: "a" },
      output: { v: 1 },
      ...overrides,
    } as unknown as RunArtifact["trajectory"][number]],
    boundaries: [{
      boundary_id: "b1",
      sequence_index: 0,
      boundary_type: "tool_call",
      name: "lookup",
      started_at: "2026-01-01T00:00:00.000Z",
      input: { q: "a" },
      output: { v: 1 },
    }],
  }) as unknown as RunArtifact;
}

describe("evidence fingerprints", () => {
  it("detects content changes that preserve trajectory length", () => {
    const a = artifact();
    const b = artifact({ output: { v: 2 } });
    expect(a.trajectory).toHaveLength(b.trajectory.length);
    expect(evidenceFingerprintV1(a)).toBe(evidenceFingerprintV1(b));
    expect(evidenceFingerprint(a)).not.toBe(evidenceFingerprint(b));
  });

  it("ignores timestamp-only metadata for v2", () => {
    const a = artifact();
    const b = artifact();
    b.execution = { ...b.execution, started_at: "2026-02-01T00:00:00.000Z" };
    expect(evidenceFingerprint(a)).toBe(evidenceFingerprint(b));
  });

  it("matches stored v1 fingerprints against current v1 of the same artifact", () => {
    const a = artifact();
    expect(fingerprintsMatch(evidenceFingerprintV1(a), evidenceFingerprint(a), a)).toBe(true);
  });
});
