import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runArtifactSchema, type RunArtifact } from "@/lib/core/contracts/runArtifact";

/** What must stay the same between two captures. Ids and times differ by design. */
export function fixtureShape(run: RunArtifact) {
  return {
    run_id: run.identity.run_id,
    status: run.execution.status,
    steps: run.trajectory.map((s) => [s.name, s.status]),
    boundaries: run.boundaries.map((b) => [
      b.sequence_index, b.boundary_type, b.name, b.side_effect_class, b.replayability,
      b.content_hashes?.input_hash ?? b.input.hash, b.content_hashes?.output_hash ?? b.output?.hash,
    ]),
    configuration_hash: run.configuration_snapshot?.configuration_hash ? "present" : "absent",
    outcome: run.evidence?.final_outcome?.status,
  };
}

/**
 * Returns the checked-in fixture. A test never writes it: only
 * `npm run fixtures:regenerate` does, and the diff is then reviewed.
 */
export function goldenFixture(name: string, captured: RunArtifact): RunArtifact {
  const path = resolve(process.cwd(), "tests/fixtures/canonical", name);
  if (process.env.REEPROV_WRITE_FIXTURES === "1") writeFileSync(path, JSON.stringify(captured, null, 2), "utf8");
  return runArtifactSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
