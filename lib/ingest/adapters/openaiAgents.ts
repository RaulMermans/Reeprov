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
  /** Name of the agent this span ran in. */
  agent?: string;
  from_agent?: string;
  to_agent?: string;
  model?: string;
  provider?: string;
  input_tokens?: number;
  output_tokens?: number;
}

interface AgentsPayload {
  adapter?: string;
  trace_id?: string;
  agent_name?: string;
  run_id?: string;
  /** Why the run failed, if it did. */
  error?: string;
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
    const attributed = (body.spans ?? []).some((span) => span.agent);
    for (const span of body.spans ?? []) {
      const failed = Boolean(span.error);
      const shared = {
        run_id: runId,
        workflow_id: body.agent_name ?? "openai-agents",
        node_id: span.name || span.id,
        agent_id: attributed ? span.agent : body.agent_name,
      };
      const metadata = {
        source_adapter: "openai-agents",
        source_node_id: span.id,
        span_type: span.type,
        name: span.name,
        ...(span.error ? { error_message: span.error } : {}),
        ...(span.type === "function" ? { tool_name: span.name } : {}),
        ...(span.type === "generation"
          ? { model: span.model, provider: span.provider, input_tokens: span.input_tokens, output_tokens: span.output_tokens }
          : {}),
        ...(span.type === "handoff" ? { from_agent_id: span.from_agent, to_agent_id: span.to_agent } : {}),
      };
      const parent = span.parent_id ? `${runId}:${span.parent_id}:start` : undefined;
      if (span.type === "handoff") {
        events.push({
          ...shared, event_id: `${runId}:${span.id}:start`, parent_event_id: parent, timestamp: span.started_at,
          event_type: "agent_handoff", status: failed ? "failed" : "completed", metadata,
        });
        continue;
      }
      const [startType, endType]: [TraceEvent["event_type"], TraceEvent["event_type"]] =
        span.type === "generation" ? ["model_call_started", "model_call_completed"]
        : span.type === "function" ? ["tool_call_started", failed ? "tool_call_failed" : "tool_call_completed"]
        : ["node_started", failed ? "node_failed" : "node_completed"];
      events.push({
        ...shared, event_id: `${runId}:${span.id}:start`, parent_event_id: parent, timestamp: span.started_at,
        event_type: startType, status: "started", input_summary: span.input_summary, metadata,
      }, {
        ...shared, event_id: `${runId}:${span.id}:end`, parent_event_id: `${runId}:${span.id}:start`,
        timestamp: span.ended_at ?? span.started_at, event_type: endType, status: failed ? "failed" : "completed",
        output_summary: span.output_summary ?? span.error, metadata,
      });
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
      failed: Boolean(body.error),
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
