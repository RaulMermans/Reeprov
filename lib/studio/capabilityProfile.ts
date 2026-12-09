import type { CaptureReadinessReport, ReadinessLevel } from "@/lib/projects/captureReadiness";

export type CapabilityState =
  | "verified"
  | "available"
  | "partial"
  | "unsupported"
  | "unverified"
  | "not_configured";

export interface CapabilityItem {
  id: string;
  label: string;
  state: CapabilityState;
  detail: string;
}

function fromDimension(
  report: CaptureReadinessReport | null | undefined,
  category: string,
): ReadinessLevel | undefined {
  return report?.dimensions.find((d) => d.category === category)?.level;
}

function mapLevel(level: ReadinessLevel | undefined, absent: CapabilityState = "not_configured"): CapabilityState {
  if (!level) return absent;
  if (level === "COMPLETE") return "available";
  if (level === "PARTIAL") return "partial";
  if (level === "NOT_APPLICABLE") return "unsupported";
  return absent;
}

/**
 * Independent capability flags from existing capture-readiness evidence.
 * Never invents a percentage score for the OS profile.
 */
export function capabilitiesFromReadiness(
  report: CaptureReadinessReport | null | undefined,
): CapabilityItem[] {
  if (!report) {
    return [
      { id: "observation", label: "Execution observation", state: "not_configured", detail: "No capture evidence for this agent yet." },
      { id: "boundaries", label: "Boundary capture", state: "not_configured", detail: "No run artifact to inspect." },
      { id: "io", label: "Input/output inspection", state: "not_configured", detail: "No captured payloads." },
      { id: "state", label: "State visibility", state: "not_configured", detail: "No state snapshots." },
      { id: "replay", label: "Replay eligibility", state: "unsupported", detail: "Replay requires captured boundaries and a host adapter." },
      { id: "checkpoints", label: "Checkpoint availability", state: "not_configured", detail: "No checkpoints recorded." },
      { id: "restore", label: "Checkpoint restoration", state: "unsupported", detail: "Restoration requires a registered restorable checkpoint and host adapter." },
      { id: "evals", label: "Evaluation coverage", state: "not_configured", detail: "No evaluation assertions recorded." },
      { id: "regression", label: "Regression eligibility", state: "not_configured", detail: "Baselines and evals are required." },
    ];
  }

  const replay = report.replayProjection;
  const replayState: CapabilityState = replay.isFullyReplayable
    ? "available"
    : replay.projectedMode === "UNSUPPORTED"
      ? "unsupported"
      : "partial";

  const restoreState: CapabilityState = replay.canForkFromCheckpoint
    ? "unverified"
    : "unsupported";

  return [
    {
      id: "observation",
      label: "Execution observation",
      state: mapLevel(fromDimension(report, "RUN_LIFECYCLE")),
      detail: report.dimensions.find((d) => d.category === "RUN_LIFECYCLE")?.details ?? "Lifecycle evidence missing.",
    },
    {
      id: "boundaries",
      label: "Boundary capture",
      state: mapLevel(fromDimension(report, "MODEL") ?? fromDimension(report, "TOOLS"), "partial"),
      detail: "Model and tool boundaries from the last observed run.",
    },
    {
      id: "io",
      label: "Input/output inspection",
      state: mapLevel(fromDimension(report, "EVIDENCE") ?? fromDimension(report, "MODEL")),
      detail: "Payload visibility depends on capture policy and redaction.",
    },
    {
      id: "state",
      label: "State visibility",
      state: mapLevel(fromDimension(report, "STATE") ?? fromDimension(report, "MEMORY") ?? fromDimension(report, "CONTEXT")),
      detail: report.dimensions.find((d) => d.category === "STATE" || d.category === "MEMORY")?.details ?? "No state dimension recorded.",
    },
    {
      id: "replay",
      label: "Replay eligibility",
      state: replayState,
      detail: replay.explanation,
    },
    {
      id: "checkpoints",
      label: "Checkpoint availability",
      state: mapLevel(fromDimension(report, "CHECKPOINTS"), replay.hasStateSnapshots ? "available" : "not_configured"),
      detail: replay.hasStateSnapshots ? "State snapshots present on the last run." : "No checkpoint snapshots on the last run.",
    },
    {
      id: "restore",
      label: "Checkpoint restoration",
      state: restoreState,
      detail: replay.canForkFromCheckpoint
        ? "Checkpoints exist; restorability still requires a verified host adapter (not assumed here)."
        : "No restorable checkpoint evidence.",
    },
    {
      id: "evals",
      label: "Evaluation coverage",
      state: mapLevel(fromDimension(report, "EVALS")),
      detail: report.dimensions.find((d) => d.category === "EVALS")?.details ?? "No evals.",
    },
    {
      id: "regression",
      label: "Regression eligibility",
      state: fromDimension(report, "EVALS") === "COMPLETE" ? "available" : "not_configured",
      detail: "Regression gates use stored eval suites and baselines, not a successful run alone.",
    },
  ];
}
