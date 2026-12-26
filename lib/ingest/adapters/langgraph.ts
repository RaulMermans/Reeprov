import type { TraceEvent } from "@/lib/proof-layer/schemas";
import type { AdapterCapabilities, IngestionAdapter, IngestionContext, NormalizationResult, ValidationResult } from "../types";

export const LANGGRAPH_ADAPTER_VERSION = "1.0.0";

interface LangGraphNode {
  id: string;
  name: string;
  kind?: "node" | "model" | "tool";
  parent_id?: string;
  started_at: string;
  ended_at?: string;
  status?: "completed" | "failed";
  route?: string;
  checkpoint_id?: string;
  input_summary?: string;
  output_summary?: string;
  /** Position in the graph run, as LangGraph reports it. */
  step?: number;
  model?: string;
  provider?: string;
  input_tokens?: number;
  output_tokens?: number;
}

interface LangGraphPayload {
  adapter?: string;
  thread_id?: string;
  graph_name?: string;
  run_id?: string;
  /** Why the run failed, if it did. */
  error?: string;
  nodes?: LangGraphNode[];
}

export const langgraphAdapter: IngestionAdapter = {
  id: "langgraph",
  version: LANGGRAPH_ADAPTER_VERSION,
  validate(payload: unknown): ValidationResult {
    const body = payload as LangGraphPayload;
    if (!body || typeof body !== "object") return { ok: false, errors: ["invalid_payload"] };
    if (!Array.isArray(body.nodes) || body.nodes.length === 0) return { ok: false, errors: ["nodes_required"] };
    return { ok: true, errors: [] };
  },
  normalize(payload: unknown, context: IngestionContext): NormalizationResult {
    const body = payload as LangGraphPayload;
    const runId = (body.run_id || `lg_${context.projectId}_${body.thread_id ?? "thread"}`).replace(/[^a-zA-Z0-9_-]/g, "_");
    const events: TraceEvent[] = [];
    const warnings: string[] = [];
    for (const node of body.nodes ?? []) {
      const failed = node.status === "failed";
      const startType = node.kind === "model" ? "model_call_started" : node.kind === "tool" ? "tool_call_started" : "node_started";
      const endType = node.kind === "model"
        ? "model_call_completed"
        : node.kind === "tool"
          ? (failed ? "tool_call_failed" : "tool_call_completed")
          : (failed ? "node_failed" : "node_completed");
      if (node.checkpoint_id) warnings.push("checkpoint_metadata_not_restorable");
      const metadata = {
        source_adapter: "langgraph",
        source_node_id: node.id,
        name: node.name,
        thread_id: body.thread_id,
        route: node.route,
        step: node.step,
        checkpoint_id: node.checkpoint_id,
        checkpoint_restorable: false,
        ...(node.kind === "tool" ? { tool_name: node.name } : {}),
        ...(node.kind === "model"
          ? { model: node.model, provider: node.provider, input_tokens: node.input_tokens, output_tokens: node.output_tokens }
          : {}),
      };
      events.push({
        event_id: `${runId}:${node.id}:start`,
        run_id: runId,
        workflow_id: body.graph_name ?? "langgraph",
        node_id: node.name || node.id,
        parent_event_id: node.parent_id ? `${runId}:${node.parent_id}:start` : undefined,
        timestamp: node.started_at,
        event_type: startType,
        status: "started",
        input_summary: node.input_summary,
        metadata,
      });
      events.push({
        event_id: `${runId}:${node.id}:end`,
        run_id: runId,
        workflow_id: body.graph_name ?? "langgraph",
        node_id: node.name || node.id,
        parent_event_id: `${runId}:${node.id}:start`,
        timestamp: node.ended_at ?? node.started_at,
        event_type: endType,
        status: failed ? "failed" : "completed",
        output_summary: node.output_summary,
        metadata,
      });
    }
    return {
      adapterId: "langgraph",
      adapterVersion: LANGGRAPH_ADAPTER_VERSION,
      sourceSchemaVersion: "reeprov-langgraph-1.0.0",
      runId,
      workflowId: body.graph_name ?? "langgraph",
      summary: `LangGraph ${body.graph_name ?? "graph"} thread ${body.thread_id ?? "unknown"}`,
      events,
      completeness: "complete",
      failed: Boolean(body.error),
      imported: Boolean(context.imported),
      warnings,
      unsupportedFields: [],
      source: { traceId: body.thread_id, spanIds: (body.nodes ?? []).map((n) => n.id) },
      provenance: {
        source_adapter: "langgraph",
        adapter_version: LANGGRAPH_ADAPTER_VERSION,
        checkpoint_restore: false,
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
