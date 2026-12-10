import type { TraceEvent } from "@/lib/proof-layer/schemas";
import type { AdapterCapabilities, IngestionAdapter, IngestionContext, NormalizationResult, ValidationResult } from "../types";

export const OPENAI_AGENTS_ADAPTER_VERSION = "1.0.0";

interface AgentsSpan {
  id: string;
  name: string;
  type?: "agent" | "generation" | "function" | "handoff" | "guardrail" | "custom";
  parent_id?: string;
  started_at: string;
  ended_at?: string;
  error?: string;
  input_summary?: string;
  output_summary?: string;
}

interface AgentsPayload {
  adapter?: string;
  trace_id?: string;
  agent_name?: string;
  run_id?: string;
  spans?: AgentsSpan[];
}

export const openaiAgentsAdapter: IngestionAdapter = {
  id: "openai-agents",
  version: OPENAI_AGENTS_ADAPTER_VERSION,
  validate(payload: unknown): ValidationResult {
    const body = payload as AgentsPayload;
    if (!body || typeof body !== "object") return { ok: false, errors: ["invalid_payload"] };
    if (!Array.isArray(body.spans) || body.spans.length === 0) return { ok: false, errors: ["spans_required"] };
    return { ok: true, errors: [] };
  },
  normalize(payload: unknown, context: IngestionContext): NormalizationResult {
    const body = payload as AgentsPayload;
    const runId = (body.run_id || `oai_${context.projectId}_${body.trace_id ?? "trace"}`).replace(/[^a-zA-Z0-9_-]/g, "_");
    const events: TraceEvent[] = [];
    for (const span of body.spans ?? []) {
      const failed = Boolean(span.error);
      let startType: TraceEvent["event_type"] = "node_started";
      let endType: TraceEvent["event_type"] = failed ? "node_failed" : "node_completed";
      if (span.type === "generation") {
        startType = "model_call_started";
        endType = "model_call_completed";
      } else if (span.type === "function") {
        startType = "tool_call_started";
        endType = failed ? "tool_call_failed" : "tool_call_completed";
      } else if (span.type === "handoff") {
        startType = "agent_handoff";
        endType = "agent_handoff";
      }
      events.push({
        event_id: `${runId}:${span.id}:start`,
        run_id: runId,
        workflow_id: body.agent_name ?? "openai-agents",
        node_id: span.id,
        agent_id: body.agent_name,
        parent_event_id: span.parent_id ? `${runId}:${span.parent_id}:start` : undefined,
        timestamp: span.started_at,
        event_type: startType,
        status: "started",
        input_summary: span.input_summary,
        metadata: { source_adapter: "openai-agents", span_type: span.type },
      });
      if (startType !== "agent_handoff") {
        events.push({
          event_id: `${runId}:${span.id}:end`,
          run_id: runId,
          workflow_id: body.agent_name ?? "openai-agents",
          node_id: span.id,
          agent_id: body.agent_name,
          parent_event_id: `${runId}:${span.id}:start`,
          timestamp: span.ended_at ?? span.started_at,
          event_type: endType,
          status: failed ? "failed" : "completed",
          output_summary: span.output_summary ?? span.error,
          metadata: { source_adapter: "openai-agents", span_type: span.type },
        });
      }
    }
    return {
      adapterId: "openai-agents",
      adapterVersion: OPENAI_AGENTS_ADAPTER_VERSION,
      sourceSchemaVersion: "reeprov-openai-agents-1.0.0",
      runId,
      workflowId: body.agent_name ?? "openai-agents",
      summary: `OpenAI Agents ${body.agent_name ?? "agent"}`,
      events,
      completeness: "complete",
      imported: Boolean(context.imported),
      warnings: [],
      unsupportedFields: [],
      source: { traceId: body.trace_id, spanIds: (body.spans ?? []).map((s) => s.id) },
      provenance: {
        source_adapter: "openai-agents",
        adapter_version: OPENAI_AGENTS_ADAPTER_VERSION,
        replay_from_telemetry: false,
        imported: Boolean(context.imported),
      },
    };
  },
  describeCapabilities(): AdapterCapabilities {
    return {
      observation: true,
      modelSpans: true,
      toolSpans: true,
      replayFromTelemetry: false,
      checkpointRestore: false,
    };
  },
};
