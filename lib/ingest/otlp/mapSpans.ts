import type { TraceEvent } from "@/lib/proof-layer/schemas";
import type { IngestionContext, NormalizationResult } from "../types";
import { eventIdForSpan, isValidSpanId, isValidTraceId, otlpRunId } from "../identity";
import { INGEST_LIMITS } from "../limits";
import { readBool, readNumber, readString, type AttrMap } from "./attributes";
import type { DecodedSpan } from "./json";

export const OTLP_ADAPTER_VERSION = "1.0.0";
export const GENAI_SEMCONV = "https://opentelemetry.io/docs/specs/semconv/gen-ai/ (experimental, 1.37 family)";

function nanoToIso(nano?: string): string {
  if (!nano) return new Date().toISOString();
  try {
    const ms = Number(BigInt(nano) / BigInt(1_000_000));
    return new Date(ms).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function durationMs(start?: string, end?: string): number | undefined {
  if (!start || !end) return undefined;
  try {
    const ms = Number((BigInt(end) - BigInt(start)) / BigInt(1_000_000));
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  } catch {
    return undefined;
  }
}

type MappedKind = "agent" | "model" | "tool" | "retrieval" | "node";

function classify(span: DecodedSpan): MappedKind {
  const op = (readString(span.attributes, "gen_ai.operation.name") ?? "").toLowerCase();
  if (op === "invoke_agent" || op === "agent") return "agent";
  if (op === "execute_tool" || op === "tool") return "tool";
  if (op === "embeddings" || op === "retrieve" || span.name.toLowerCase().includes("retriev")) return "retrieval";
  if (op === "chat" || op === "text_completion" || op === "generate_content" || op.includes("completion")) return "model";
  const sys = (readString(span.attributes, "gen_ai.system") ?? readString(span.attributes, "gen_ai.provider.name") ?? "").toLowerCase();
  if (sys && (span.kind === 3 || span.name.toLowerCase().includes("chat"))) return "model";
  if (span.name.toLowerCase().includes("tool")) return "tool";
  if (span.name.toLowerCase().includes("agent")) return "agent";
  return "node";
}

function pairTypes(kind: MappedKind, failed: boolean): { start: TraceEvent["event_type"]; end: TraceEvent["event_type"] } {
  if (kind === "model") return { start: "model_call_started", end: "model_call_completed" };
  if (kind === "tool") return { start: "tool_call_started", end: failed ? "tool_call_failed" : "tool_call_completed" };
  if (kind === "agent") return { start: "node_started", end: failed ? "node_failed" : "node_completed" };
  return { start: "node_started", end: failed ? "node_failed" : "node_completed" };
}

function summarizeIo(attrs: AttrMap, key: string): string | undefined {
  return readString(attrs, key);
}

/**
 * Maps OTLP spans into canonical TraceEvents.
 * Does not invent prompts, tokens, or topology that the source omitted.
 */
export function mapSpansToNormalization(
  spans: DecodedSpan[],
  context: IngestionContext,
): NormalizationResult {
  const warnings: string[] = [];
  const unsupported: string[] = [];
  const accepted = spans.slice(0, INGEST_LIMITS.maxSpansPerRequest);
  if (spans.length > INGEST_LIMITS.maxSpansPerRequest) {
    warnings.push(`truncated_spans:${spans.length - INGEST_LIMITS.maxSpansPerRequest}`);
  }

  const valid = accepted.filter((span) => {
    if (!isValidTraceId(span.traceId) || !isValidSpanId(span.spanId)) {
      warnings.push(`invalid_ids:${span.spanId || "empty"}`);
      return false;
    }
    return true;
  });

  const byTrace = new Map<string, DecodedSpan[]>();
  for (const span of valid) {
    const list = byTrace.get(span.traceId) ?? [];
    list.push(span);
    byTrace.set(span.traceId, list);
  }
  if (byTrace.size > 1) warnings.push("multiple_traces_in_batch");

  const [traceId, traceSpans] = [...byTrace.entries()][0] ?? ["", []];
  const runId = otlpRunId(context.projectId, traceId);
  const events: TraceEvent[] = [];
  const spanIds: string[] = [];
  const knownParents = new Set(traceSpans.map((s) => s.spanId.toLowerCase()));
  let sawModel = false;
  let sawTool = false;
  let completeHint = Boolean(context.completeHint);

  for (const span of traceSpans) {
    spanIds.push(span.spanId);
    const failed = span.status?.code === 2;
    const kind = classify(span);
    if (kind === "model") sawModel = true;
    if (kind === "tool") sawTool = true;
    const types = pairTypes(kind, failed);
    const parentSpan = span.parentSpanId && isValidSpanId(span.parentSpanId) ? span.parentSpanId : undefined;
    if (parentSpan && !knownParents.has(parentSpan.toLowerCase())) {
      warnings.push(`missing_parent:${parentSpan}`);
    }
    if (readBool(span.attributes, "reeprov.execution.complete") === true) completeHint = true;
    if (readString(span.resource, "reeprov.project_id") || readString(span.attributes, "reeprov.project_id")) {
      warnings.push("ignored_spoofed_project_attribute");
    }
    const input = summarizeIo(span.attributes, "gen_ai.prompt")
      ?? summarizeIo(span.attributes, "gen_ai.input.messages")
      ?? summarizeIo(span.attributes, "input.value");
    const output = summarizeIo(span.attributes, "gen_ai.completion")
      ?? summarizeIo(span.attributes, "gen_ai.output.messages")
      ?? summarizeIo(span.attributes, "output.value");
    const tokensIn = readNumber(span.attributes, "gen_ai.usage.input_tokens")
      ?? readNumber(span.attributes, "gen_ai.usage.prompt_tokens");
    const tokensOut = readNumber(span.attributes, "gen_ai.usage.output_tokens")
      ?? readNumber(span.attributes, "gen_ai.usage.completion_tokens");
    const model = readString(span.attributes, "gen_ai.request.model")
      ?? readString(span.attributes, "gen_ai.response.model");
    const toolName = readString(span.attributes, "gen_ai.tool.name") ?? span.name;
    const cost = readNumber(span.attributes, "gen_ai.usage.cost") ?? readNumber(span.attributes, "cost.usd");
    for (const key of Object.keys(span.attributes)) {
      if (key.startsWith("gen_ai.") || key.startsWith("reeprov.")) continue;
      if (!["service.name", "service.version", "telemetry.sdk.name", "telemetry.sdk.language"].includes(key)
        && !key.startsWith("langgraph.") && !key.startsWith("openai.agents.")) {
        unsupported.push(key);
      }
    }

    const sharedMeta: Record<string, unknown> = {
      source_adapter: "otlp",
      source_trace_id: span.traceId,
      source_span_id: span.spanId,
      source_parent_span_id: parentSpan,
      span_kind: span.kind,
      instrumentation_scope: span.scope,
      resource: span.resource,
      gen_ai_semconv: GENAI_SEMCONV,
      relationship: parentSpan ? "observed_parent_child" : "root_or_unknown",
      ...(model ? { model } : {}),
      ...(toolName && kind === "tool" ? { tool_name: toolName } : {}),
      ...(tokensIn !== undefined ? { input_tokens: tokensIn } : {}),
      ...(tokensOut !== undefined ? { output_tokens: tokensOut } : {}),
      ...(span.links.length ? { links: span.links } : {}),
    };

    events.push({
      event_id: eventIdForSpan(span.traceId, span.spanId, "start"),
      run_id: runId,
      workflow_id: readString(span.resource, "service.name") ?? "otlp",
      node_id: span.spanId,
      parent_event_id: parentSpan ? eventIdForSpan(span.traceId, parentSpan, "start") : undefined,
      timestamp: nanoToIso(span.startTimeUnixNano),
      event_type: types.start,
      status: "started",
      input_summary: input,
      metadata: sharedMeta,
    });
    events.push({
      event_id: eventIdForSpan(span.traceId, span.spanId, "end"),
      run_id: runId,
      workflow_id: readString(span.resource, "service.name") ?? "otlp",
      node_id: span.spanId,
      parent_event_id: eventIdForSpan(span.traceId, span.spanId, "start"),
      timestamp: nanoToIso(span.endTimeUnixNano ?? span.startTimeUnixNano),
      event_type: types.end,
      status: failed ? "failed" : "completed",
      duration_ms: durationMs(span.startTimeUnixNano, span.endTimeUnixNano),
      cost_usd: cost,
      input_summary: input,
      output_summary: output,
      metadata: { ...sharedMeta, span_status: span.status, span_events: span.events.slice(0, 20) },
    });
  }

  const uniqueUnsupported = [...new Set(unsupported)].slice(0, 50);
  const completeness = completeHint ? "complete" : "partial";
  const service = traceSpans[0] ? readString(traceSpans[0].resource, "service.name") : undefined;

  return {
    adapterId: "otlp",
    adapterVersion: OTLP_ADAPTER_VERSION,
    sourceSchemaVersion: "otlp-trace-1.5.0",
    runId,
    workflowId: service ?? "otlp",
    summary: `OTLP trace ${traceId || "unknown"} (${traceSpans.length} spans)`,
    events,
    completeness,
    imported: Boolean(context.imported),
    warnings,
    unsupportedFields: uniqueUnsupported,
    source: { traceId, spanIds },
    provenance: {
      source_adapter: "otlp",
      adapter_version: OTLP_ADAPTER_VERSION,
      source_schema_version: "otlp-trace-1.5.0",
      gen_ai_semconv: GENAI_SEMCONV,
      service_name: service,
      saw_model_spans: sawModel,
      saw_tool_spans: sawTool,
      execution_completeness: completeness,
      imported: Boolean(context.imported),
      replay_from_telemetry: false,
    },
  };
}
