import { describe, expect, it } from "vitest";
import { langgraphAdapter } from "@/lib/ingest/adapters/langgraph";
import { openaiAgentsAdapter } from "@/lib/ingest/adapters/openaiAgents";
import { getIngestionAdapter, INGESTION_ADAPTERS } from "@/lib/ingest/registry";
import { computeCaptureReadiness } from "@/lib/projects/captureReadiness";
import { capabilitiesFromReadiness } from "@/lib/studio/capabilityProfile";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import { CANONICAL_RUN_ARTIFACT_SCHEMA_VERSION } from "@/lib/core/contracts/runArtifact";

describe("ingestion adapter registry", () => {
  it("lists versioned adapters without scattering framework branches", () => {
    expect(INGESTION_ADAPTERS.map((a) => a.id)).toEqual(
      expect.arrayContaining(["otlp", "langgraph", "openai-agents", "webhook", "rest"]),
    );
    expect(getIngestionAdapter("otlp")?.verification).toBe("compatible_unverified");
    expect(getIngestionAdapter("otlp")?.adapter.describeCapabilities().replayFromTelemetry).toBe(false);
  });
});

describe("LangGraph adapter", () => {
  it("maps a real graph export and never marks checkpoints restorable", () => {
    const result = langgraphAdapter.normalize({
      adapter: "langgraph",
      graph_name: "triage",
      thread_id: "t1",
      run_id: "lg_demo_t1",
      nodes: [
        { id: "classify", name: "classify", kind: "node", started_at: "2026-01-01T00:00:00.000Z", ended_at: "2026-01-01T00:00:01.000Z", route: "lookup" },
        { id: "lookup", name: "lookup", kind: "tool", parent_id: "classify", started_at: "2026-01-01T00:00:01.000Z", ended_at: "2026-01-01T00:00:02.000Z" },
        { id: "fail", name: "fail", kind: "node", started_at: "2026-01-01T00:00:02.000Z", ended_at: "2026-01-01T00:00:03.000Z", status: "failed", checkpoint_id: "ckpt-1" },
      ],
    }, { projectId: "lg" });
    expect(result.events.some((e) => e.event_type === "tool_call_completed")).toBe(true);
    expect(result.events.some((e) => e.event_type === "node_failed")).toBe(true);
    expect(result.warnings).toContain("checkpoint_metadata_not_restorable");
    expect(result.provenance["checkpoint_restore"]).toBe(false);
  });
});

describe("OpenAI Agents adapter", () => {
  it("maps generation, tool, and handoff spans", () => {
    const result = openaiAgentsAdapter.normalize({
      adapter: "openai-agents",
      agent_name: "Triage",
      trace_id: "tr_1",
      run_id: "oai_demo_1",
      spans: [
        { id: "agent", name: "Triage", type: "agent", started_at: "2026-01-01T00:00:00.000Z", ended_at: "2026-01-01T00:00:03.000Z" },
        { id: "gen", name: "generation", type: "generation", parent_id: "agent", started_at: "2026-01-01T00:00:00.000Z", ended_at: "2026-01-01T00:00:01.000Z" },
        { id: "tool", name: "lookup", type: "function", parent_id: "agent", started_at: "2026-01-01T00:00:01.000Z", ended_at: "2026-01-01T00:00:02.000Z" },
        { id: "hand", name: "handoff", type: "handoff", parent_id: "agent", started_at: "2026-01-01T00:00:02.000Z", ended_at: "2026-01-01T00:00:03.000Z" },
      ],
    }, { projectId: "oai" });
    expect(result.events.some((e) => e.event_type === "model_call_completed")).toBe(true);
    expect(result.events.some((e) => e.event_type === "tool_call_completed")).toBe(true);
    expect(result.events.some((e) => e.event_type === "agent_handoff")).toBe(true);
  });
});

describe("capability honesty for telemetry", () => {
  it("does not mark OTLP observation as replayable", async () => {
    const artifact = {
      schema_version: CANONICAL_RUN_ARTIFACT_SCHEMA_VERSION,
      identity: { run_id: "otlp_x", project_id: "p", workflow_id: "otlp" },
      execution: { status: "running", started_at: "2026-01-01T00:00:00.000Z", summary: "trace" },
      provenance: {
        capture_method: "http_api",
        captured_by: "otlp",
        redaction_verified: true,
        metadata: { source_adapter: "otlp", source_trace_id: "aa".repeat(16), replay_from_telemetry: false },
      },
      boundaries: [],
      trajectory: [],
    } as unknown as RunArtifact;
    const report = await computeCaptureReadiness(artifact);
    expect(report.replayProjection.isFullyReplayable).toBe(false);
    expect(capabilitiesFromReadiness(report).find((c) => c.id === "replay")?.state).not.toBe("available");
  });
});
