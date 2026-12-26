import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONNECT_METHODS, FRAMEWORK_COMPATIBILITY, availabilityLabel, methodSelectableForOnboarding } from "../connectMethods";
import { buildSetupSnippet, DEMO_INGEST_KEY_PLACEHOLDER } from "../setupSnippets";
import {
  diagnosticFor,
  lifecycleFromEvidence,
  shouldStopPolling,
} from "../connectionLifecycle";
import { capabilitiesFromReadiness } from "../capabilityProfile";

describe("setup snippets", () => {
  it("uses the Python SDK, not a urllib-only path", () => {
    const snippet = buildSetupSnippet({
      language: "python",
      projectId: "p1",
      projectName: "P1",
      endpoint: "http://127.0.0.1:3000",
      ingestKey: "ree_live_secret",
    });
    expect(snippet).toContain("from reeprov_client import ReeprovClient");
    expect(snippet).toContain("pip install reeprov-client");
    expect(snippet).toContain("ree_live_secret");
  });

  it("masks ingest keys in demo mode", () => {
    const snippet = buildSetupSnippet({
      language: "typescript",
      projectId: "p1",
      projectName: "P1",
      endpoint: "http://127.0.0.1:3000",
      ingestKey: "ree_live_secret",
      demoMode: true,
    });
    expect(snippet).toContain(DEMO_INGEST_KEY_PLACEHOLDER);
    expect(snippet).not.toContain("ree_live_secret");
  });

  it("emits a REST sequence for other languages", () => {
    const snippet = buildSetupSnippet({
      language: "other",
      projectId: "p1",
      projectName: "P1",
      endpoint: "http://127.0.0.1:3000",
      ingestKey: "k",
    });
    expect(snippet).toContain("/api/runs/start");
    expect(snippet).toContain("/api/traces/boundaries");
    expect(snippet).toContain("/api/runs/complete");
  });
});

describe("connection lifecycle", () => {
  it("does not mark connected before a persisted run", () => {
    expect(lifecycleFromEvidence({ configured: true, waiting: true })).toBe("awaiting_first_execution");
    expect(lifecycleFromEvidence({ configured: true, runId: "r1" })).toBe("connected");
    expect(lifecycleFromEvidence({ configured: true, demoMode: true, runId: "r1" })).toBe("not_configured");
  });

  it("stops polling on unmount, success, or timeout", () => {
    expect(shouldStopPolling({ unmounted: true, succeeded: false, timedOut: false })).toBe(true);
    expect(shouldStopPolling({ unmounted: false, succeeded: true, timedOut: false })).toBe(true);
    expect(shouldStopPolling({ unmounted: false, succeeded: false, timedOut: true })).toBe(true);
    expect(shouldStopPolling({ unmounted: false, succeeded: false, timedOut: false })).toBe(false);
  });

  it("maps diagnostics to recovery text", () => {
    expect(diagnosticFor("invalid_credentials").recovery).toMatch(/Rotate/);
    expect(diagnosticFor("project_mismatch").code).toBe("project_mismatch");
  });
});

describe("registry truthfulness", () => {
  it("offers only verified methods, each with evidence that exists", () => {
    const offered = CONNECT_METHODS.filter(methodSelectableForOnboarding);
    expect(offered.map((m) => m.id).sort()).toEqual(["langgraph", "offline-import", "openai-agents", "otlp", "python", "rest", "typescript", "webhook"]);
    for (const method of offered) expect(existsSync(method.verificationReference), method.id).toBe(true);
  });

  it("offers live onboarding for verified OTLP and native adapters", () => {
    expect(methodSelectableForOnboarding(CONNECT_METHODS.find((m) => m.id === "otlp")!)).toBe(true);
    expect(CONNECT_METHODS.find((m) => m.id === "otlp")?.availability).not.toBe("verified_generic_sdk");
    expect(methodSelectableForOnboarding(CONNECT_METHODS.find((m) => m.id === "langgraph")!)).toBe(true);
    expect(FRAMEWORK_COMPATIBILITY.find((row) => row.id === "langgraph")?.availability).toBe("verified_native_adapter");
    expect(FRAMEWORK_COMPATIBILITY.find((row) => row.id === "crewai")?.availability).toBe("compatible_unverified");
    expect(availabilityLabel("verified_generic_sdk")).toContain("generic SDK");
  });
});

describe("capability profile extras", () => {
  it("does not grant checkpoints or regression from snapshots and evals alone", () => {
    const items = capabilitiesFromReadiness({
      runId: "r-state",
      overallScore: 80,
      rating: "ACTIONABLE",
      hasComparableBaseline: false,
      dimensions: [
        { name: "State", category: "STATE", level: "COMPLETE", details: "snapshot", score: 10 },
        { name: "Checkpoints", category: "CHECKPOINTS", level: "ABSENT", details: "none", score: 0 },
        { name: "Evals", category: "EVALS", level: "COMPLETE", details: "1 eval", score: 10 },
      ],
      replayProjection: {
        projectedMode: "UNSUPPORTED",
        isFullyReplayable: false,
        canForkFromCheckpoint: false,
        hasStateSnapshots: true,
        missingRequirements: ["registered checkpoint"],
        explanation: "Snapshots only.",
      },
      recommendations: [],
    });
    expect(items.find((i) => i.id === "state")?.state).toBe("available");
    expect(items.find((i) => i.id === "checkpoints")?.state).toBe("missing_prerequisites");
    expect(items.find((i) => i.id === "restore")?.state).toBe("unsupported");
    expect(items.find((i) => i.id === "evals")?.state).toBe("available");
    expect(items.find((i) => i.id === "regression")?.state).toBe("missing_prerequisites");
    expect(items.find((i) => i.id === "replay")?.state).not.toBe("verified");
  });

  it("does not label eligible replay as verified", () => {
    const items = capabilitiesFromReadiness({
      runId: "r-replay",
      overallScore: 90,
      rating: "OPTIMAL",
      dimensions: [
        { name: "Run Lifecycle", category: "RUN_LIFECYCLE", level: "COMPLETE", details: "ok", score: 10 },
      ],
      replayProjection: {
        projectedMode: "DETERMINISTIC_MOCK",
        isFullyReplayable: true,
        canForkFromCheckpoint: false,
        hasStateSnapshots: false,
        missingRequirements: [],
        explanation: "Boundaries complete.",
      },
      recommendations: [],
    });
    expect(items.find((i) => i.id === "replay")?.state).toBe("available");
    expect(items.find((i) => i.id === "replay")?.verificationStatus).toBe("unverified");
  });

  it("never treats observation as restoration", () => {
    const items = capabilitiesFromReadiness({
      runId: "r1",
      overallScore: 50,
      rating: "BASIC",
      dimensions: [
        { name: "Run Lifecycle", category: "RUN_LIFECYCLE", level: "COMPLETE", details: "ok", score: 10 },
      ],
      replayProjection: {
        projectedMode: "UNSUPPORTED",
        isFullyReplayable: false,
        canForkFromCheckpoint: false,
        hasStateSnapshots: false,
        missingRequirements: ["host adapter"],
        explanation: "No replay evidence.",
      },
      recommendations: [],
    });
    expect(items.find((i) => i.id === "observation")?.state).toBe("available");
    expect(items.find((i) => i.id === "restore")?.state).toBe("unsupported");
    expect(items.find((i) => i.id === "fork")?.state).toBe("unsupported");
    expect(items.find((i) => i.id === "observation")?.evidenceReferences).toContain("run:r1");
  });
});
