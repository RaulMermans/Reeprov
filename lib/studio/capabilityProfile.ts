import type { CaptureReadinessReport, ReadinessLevel } from "@/lib/projects/captureReadiness";

export type CapabilityState =
  | "verified"
  | "available"
  | "partial"
  | "unsupported"
  | "unverified"
  | "not_configured"
  | "missing_prerequisites";

export type CapabilityProvenance = "capture_readiness" | "none";

export interface CapabilityItem {
  id: string;
  label: string;
  state: CapabilityState;
  detail: string;
  evidenceReferences: string[];
  missingPrerequisites: string[];
  nextStep: string;
  provenance: CapabilityProvenance;
  verificationStatus: "verified" | "inferred" | "unverified";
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
  if (level === "ABSENT") return "missing_prerequisites";
  return absent;
}

function item(
  partial: Omit<CapabilityItem, "provenance" | "verificationStatus" | "evidenceReferences" | "missingPrerequisites" | "nextStep"> &
    Partial<Pick<CapabilityItem, "evidenceReferences" | "missingPrerequisites" | "nextStep" | "provenance" | "verificationStatus">>,
): CapabilityItem {
  const state = partial.state;
  return {
    evidenceReferences: [],
    missingPrerequisites: [],
    nextStep: "Instrument start/complete and inspect the first persisted run.",
    provenance: "none",
    verificationStatus: state === "verified" || state === "available" ? "inferred" : "unverified",
    ...partial,
  };
}

const EMPTY: CapabilityItem[] = [
  item({
    id: "observation",
    label: "Execution observation",
    state: "not_configured",
    detail: "No capture evidence for this agent yet.",
    nextStep: "POST /api/runs/start then /api/runs/complete (or the SDK equivalents).",
  }),
  item({
    id: "inspection",
    label: "Structured inspection",
    state: "not_configured",
    detail: "No captured inputs, outputs, or boundaries.",
  }),
  item({
    id: "boundaries",
    label: "Boundary capture",
    state: "not_configured",
    detail: "No run artifact to inspect.",
  }),
  item({
    id: "model",
    label: "Model-call inspection",
    state: "not_configured",
    detail: "No model-call evidence.",
  }),
  item({
    id: "tools",
    label: "Tool-call inspection",
    state: "not_configured",
    detail: "No tool-call evidence.",
  }),
  item({
    id: "io",
    label: "Input/output inspection",
    state: "not_configured",
    detail: "No captured payloads.",
  }),
  item({
    id: "state",
    label: "State visibility",
    state: "not_configured",
    detail: "No state snapshots.",
  }),
  item({
    id: "replay",
    label: "Recorded replay",
    state: "unsupported",
    detail: "Replay requires captured boundaries and a compatible host adapter. Observation alone is not replayability.",
    nextStep: "Do not treat a successful first run as replay-ready.",
  }),
  item({
    id: "checkpoints",
    label: "Checkpoint inspection",
    state: "not_configured",
    detail: "No checkpoints recorded.",
  }),
  item({
    id: "restore",
    label: "Checkpoint restoration",
    state: "unsupported",
    detail: "A checkpoint identifier does not prove restoration is supported.",
  }),
  item({
    id: "fork",
    label: "Fork eligibility",
    state: "unsupported",
    detail: "Forking requires a restorable checkpoint and a verified host adapter.",
  }),
  item({
    id: "evals",
    label: "Evaluation readiness",
    state: "not_configured",
    detail: "No evaluation assertions recorded.",
  }),
  item({
    id: "regression",
    label: "Regression qualification",
    state: "not_configured",
    detail: "Baselines and evals are required. An eval result does not prove a regression improvement.",
  }),
];

/**
 * Independent capability flags from existing capture-readiness evidence.
 * Never invents a percentage score for the OS profile.
 * Never infers replay or restoration from framework names.
 */
export function capabilitiesFromReadiness(
  report: CaptureReadinessReport | null | undefined,
): CapabilityItem[] {
  if (!report) return EMPTY;

  const provenance: CapabilityProvenance = "capture_readiness";
  const replay = report.replayProjection;
  const replayState: CapabilityState = replay.isFullyReplayable
    ? "available"
    : replay.projectedMode === "UNSUPPORTED"
      ? "unsupported"
      : "partial";

  const checkpointLevel = fromDimension(report, "CHECKPOINTS");
  const restoreState: CapabilityState = replay.canForkFromCheckpoint ? "unverified" : "unsupported";
  const evalsComplete = fromDimension(report, "EVALS") === "COMPLETE";
  const hasBaseline = Boolean(report.hasComparableBaseline);
  const regressionState: CapabilityState = hasBaseline && evalsComplete
    ? "unverified"
    : evalsComplete
      ? "missing_prerequisites"
      : "not_configured";
  const runRef = report.runId ? [`run:${report.runId}`] : [];

  return [
    item({
      id: "observation",
      label: "Execution observation",
      state: mapLevel(fromDimension(report, "RUN_LIFECYCLE")),
      detail: report.dimensions.find((d) => d.category === "RUN_LIFECYCLE")?.details ?? "Lifecycle evidence missing.",
      evidenceReferences: runRef,
      provenance,
      verificationStatus: fromDimension(report, "RUN_LIFECYCLE") === "COMPLETE" ? "verified" : "inferred",
      nextStep: "Open the persisted run in Executions.",
    }),
    item({
      id: "inspection",
      label: "Structured inspection",
      state: mapLevel(fromDimension(report, "EVIDENCE") ?? fromDimension(report, "MODEL") ?? fromDimension(report, "TOOLS")),
      detail: "Valid captured inputs, outputs, or boundaries.",
      evidenceReferences: runRef,
      provenance,
    }),
    item({
      id: "boundaries",
      label: "Boundary capture",
      state: mapLevel(fromDimension(report, "MODEL") ?? fromDimension(report, "TOOLS"), "partial"),
      detail: "Model and tool boundaries from the last observed run.",
      evidenceReferences: runRef,
      provenance,
    }),
    item({
      id: "model",
      label: "Model-call inspection",
      state: mapLevel(fromDimension(report, "MODEL")),
      detail: report.dimensions.find((d) => d.category === "MODEL")?.details ?? "No model-call dimension.",
      evidenceReferences: runRef,
      provenance,
      nextStep: "Record modelCallCompleted after a real or mock model boundary.",
    }),
    item({
      id: "tools",
      label: "Tool-call inspection",
      state: mapLevel(fromDimension(report, "TOOLS")),
      detail: report.dimensions.find((d) => d.category === "TOOLS")?.details ?? "No tool-call dimension.",
      evidenceReferences: runRef,
      provenance,
    }),
    item({
      id: "io",
      label: "Input/output inspection",
      state: mapLevel(fromDimension(report, "EVIDENCE") ?? fromDimension(report, "MODEL")),
      detail: "Payload visibility depends on capture policy and redaction.",
      evidenceReferences: runRef,
      provenance,
    }),
    item({
      id: "state",
      label: "State visibility",
      state: mapLevel(fromDimension(report, "STATE") ?? fromDimension(report, "MEMORY") ?? fromDimension(report, "CONTEXT")),
      detail: report.dimensions.find((d) => d.category === "STATE" || d.category === "MEMORY")?.details ?? "No state dimension recorded.",
      evidenceReferences: runRef,
      provenance,
    }),
    item({
      id: "replay",
      label: "Recorded replay",
      state: replayState,
      detail: replay.explanation,
      evidenceReferences: runRef,
      missingPrerequisites: replay.missingRequirements,
      provenance,
      verificationStatus: "unverified",
      nextStep: replay.isFullyReplayable
        ? "Eligible recorded replay is not verified replay. Run host-replay on the TypeScript adapter to verify. Python host replay is unsupported."
        : "Capture restorable checkpoints and a compatible host adapter before claiming replay.",
    }),
    item({
      id: "checkpoints",
      label: "Checkpoint inspection",
      state: mapLevel(checkpointLevel, "not_configured"),
      detail: checkpointLevel === "COMPLETE" || checkpointLevel === "PARTIAL"
        ? (report.dimensions.find((d) => d.category === "CHECKPOINTS")?.details ?? "Checkpoint records present.")
        : replay.hasStateSnapshots
          ? "State snapshots are visible. They are not checkpoint evidence."
          : "No checkpoint records on the last run.",
      evidenceReferences: runRef,
      missingPrerequisites: checkpointLevel === "COMPLETE" || checkpointLevel === "PARTIAL"
        ? []
        : ["Explicit checkpoint records (registered capture), not ordinary state snapshots."],
      provenance,
      verificationStatus: checkpointLevel === "COMPLETE" ? "inferred" : "unverified",
    }),
    item({
      id: "restore",
      label: "Checkpoint restoration",
      state: restoreState,
      detail: replay.canForkFromCheckpoint
        ? "Checkpoints exist; restorability still requires a verified host adapter (not assumed here)."
        : "No restorable checkpoint evidence.",
      evidenceReferences: runRef,
      provenance,
      verificationStatus: "unverified",
      nextStep: "Call registerCheckpoint with adapter identity; do not infer restore from checkpoint_id alone.",
    }),
    item({
      id: "fork",
      label: "Fork eligibility",
      state: restoreState,
      detail: "Fork uses the same restorable-checkpoint contract as restoration.",
      evidenceReferences: runRef,
      provenance,
      verificationStatus: "unverified",
    }),
    item({
      id: "evals",
      label: "Evaluation readiness",
      state: mapLevel(fromDimension(report, "EVALS")),
      detail: report.dimensions.find((d) => d.category === "EVALS")?.details ?? "No evals.",
      evidenceReferences: runRef,
      provenance,
    }),
    item({
      id: "regression",
      label: "Regression qualification",
      state: regressionState,
      detail: hasBaseline && evalsComplete
        ? "Eval coverage and a comparable baseline exist. Verified improvement still requires a passing regression gate."
        : evalsComplete
          ? "Evaluation coverage is complete. That is not regression readiness or verified improvement."
          : "Regression gates require eval coverage plus a comparable baseline.",
      evidenceReferences: runRef,
      missingPrerequisites: hasBaseline && evalsComplete
        ? ["Executed regression comparison with a passing gate."]
        : evalsComplete
          ? ["Comparable baseline", "Matching eval suite/dataset versions"]
          : ["Evaluation assertions", "Comparable baseline"],
      provenance,
      verificationStatus: "unverified",
      nextStep: "Attach an eval suite and a baseline, then run a comparable regression. A successful run is not verified improvement.",
    }),
  ];
}
