/**
 * Reads the Moody Blues verdict back from a canonical run.
 *
 * The verdict is asserted by the program that pushed it: Reeprov checked its shape and that it
 * follows from its own checks, and did not grade the calls again.
 */

import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import { MOODY_BLUES_SOURCE, proxyVerdictSchema, type ProxyVerdict } from "./contract";

export type StoredProxyVerdict =
  /** The run did not come from a bundle. */
  | { kind: "absent" }
  /** It did, but its verdict is missing or damaged. Never a pass. */
  | { kind: "unreadable" }
  | { kind: "graded"; verdict: ProxyVerdict };

export function verdictEventId(bundleId: string): string {
  return `mbp_verdict_${bundleId}`;
}

export function readProxyVerdict(artifact: RunArtifact | null | undefined): StoredProxyVerdict {
  const metadata = artifact?.provenance.metadata;
  if (metadata?.["source"] !== MOODY_BLUES_SOURCE) return { kind: "absent" };
  const event = artifact?.evidence?.verification_events.find(
    (candidate) => candidate.event_id === verdictEventId(String(metadata["bundle_id"])),
  );
  const parsed = proxyVerdictSchema.safeParse(event?.details?.["verdict"]);
  return parsed.success ? { kind: "graded", verdict: parsed.data } : { kind: "unreadable" };
}

export function describeFinding(finding: ProxyVerdict["findings"][number]): string {
  const calls = finding.call_ids.length > 0 ? ` [${finding.call_ids.join(", ")}]` : "";
  return `${finding.check} (${finding.severity}): ${finding.message}${calls}`;
}

/** Why the verdict should be read with care: how a replay found its answers, and its warnings. */
export function describeFidelity(verdict: ProxyVerdict): string[] {
  const replay = verdict.replay_fidelity;
  if (!replay || (verdict.verdict === "PASS" && replay.warnings.length === 0)) return [];
  return [
    `Replay fidelity: ${replay.exact_count} exact, ${replay.fallback_args_count} fallback_args, `
      + `${replay.fallback_phase_count} fallback_phase, ${replay.miss_count} miss, `
      + `${replay.invalid_arguments_count} invalid arguments`,
    ...replay.warnings,
  ];
}

/** Which checks kept an INCONCLUSIVE verdict from being a pass. */
export function describeOpenChecks(verdict: ProxyVerdict): string {
  const open = Object.entries(verdict.checks).filter(([, status]) => status === "undetermined");
  return open.length > 0
    ? `undetermined: ${open.map(([check]) => check).join(", ")}`
    : "no check was exposed, so nothing was tested";
}
