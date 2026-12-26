import type { TraceEvent } from "@/lib/proof-layer/schemas";
import type { IngestionContext, NormalizationBatch, NormalizationResult } from "../types";
import { eventIdForSpan, isValidSpanId, isValidTraceId, otlpRunId } from "../identity";
import { INGEST_LIMITS } from "../limits";
import { readBool, readNumber, readString, type AttrMap } from "./attributes";
import type { DecodedSpan } from "./json";

export const OTLP_ADAPTER_VERSION = "1.0.0";
export const GENAI_SEMCONV = "https://opentelemetry.io/docs/specs/semconv/gen-ai/ (experimental, 1.37 family)";

export type TimestampProvenance = "source" | "unknown" | "invalid";

export function sourceTimestamp(nano?: string): { timestamp: string; provenance: TimestampProvenance } {
  if (!nano) return { timestamp: "", provenance: "unknown" };
  try {
    const ms = Number(BigInt(nano) / BigInt(1_000_000));
    if (!Number.isFinite(ms) || ms < 0) return { timestamp: "", provenance: "invalid" };
    const iso = new Date(ms).toISOString();
    if (iso === "Invalid Date") return { timestamp: "", provenance: "invalid" };
    return { timestamp: iso, provenance: "source" };
  } catch {
    return { timestamp: "", provenance: "invalid" };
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

function mapOneTrace(
  traceId: string,
  traceSpans: DecodedSpan[],
  context: IngestionContext,
  sharedWarnings: string[],
): NormalizationResult {
  const warnings = [...sharedWarnings];
  const unsupported: string[] = [];
  const events: TraceEvent[] = [];
  const spanIds: string[] = [];
  const knownParents = new Set(traceSpans.map((s) => s.spanId.toLowerCase()));
  let sawModel = false;
  let sawTool = false;
  let completeHint = Boolean(context.completeHint);
  const runId = otlpRunId(context.projectId, traceId);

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
    // Only the agent id attribute identifies an agent; a name is a label.
    const agentId = readString(span.attributes, "gen_ai.agent.id");
    const agentName = readString(span.attributes, "gen_ai.agent.name");
    const cost = readNumber(span.attributes, "gen_ai.usage.cost") ?? readNumber(span.attributes, "cost.usd");
    for (const key of Object.keys(span.attributes)) {
      if (key.startsWith("gen_ai.") || key.startsWith("reeprov.")) continue;
      if (!["service.name", "service.version", "telemetry.sdk.name", "telemetry.sdk.language"].includes(key)
        && !key.startsWith("langgraph.") && !key.startsWith("openai.agents.")) {
        unsupported.push(key);
      }
    }

    const startTs = sourceTimestamp(span.startTimeUnixNano);
    const endTs = sourceTimestamp(span.endTimeUnixNano ?? span.startTimeUnixNano);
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
      timestamp_provenance: startTs.provenance,
      ...(model ? { model } : {}),
      ...(agentName ? { agent_name: agentName } : {}),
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
      agent_id: agentId,
      parent_event_id: parentSpan ? eventIdForSpan(span.traceId, parentSpan, "start") : undefined,
      timestamp: startTs.timestamp,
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
      agent_id: agentId,
      parent_event_id: eventIdForSpan(span.traceId, span.spanId, "start"),
      timestamp: endTs.timestamp,
      event_type: types.end,
      status: failed ? "failed" : "completed",
      duration_ms: durationMs(span.startTimeUnixNano, span.endTimeUnixNano),
      cost_usd: cost,
      input_summary: input,
      output_summary: output,
      metadata: {
        ...sharedMeta,
        timestamp_provenance: endTs.provenance,
        span_status: span.status,
        span_events: span.events.slice(0, 20),
      },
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
    failed: traceSpans.some((span) => !span.parentSpanId && span.status?.code === 2),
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

/**
 * Maps every valid OTLP trace group in a batch to its own canonical execution.
 * Unrelated traces are never merged.
 */
export function mapSpansToBatch(
  spans: DecodedSpan[],
  context: IngestionContext,
): NormalizationBatch {
  const batchWarnings: string[] = [];
  const accepted = spans.slice(0, INGEST_LIMITS.maxSpansPerRequest);
  if (spans.length > INGEST_LIMITS.maxSpansPerRequest) {
    batchWarnings.push(`truncated_spans:${spans.length - INGEST_LIMITS.maxSpansPerRequest}`);
  }

  const rejectedGroups: NormalizationBatch["rejectedGroups"] = spans
    .slice(INGEST_LIMITS.maxSpansPerRequest)
    .map((span) => ({ traceId: span.traceId || "", reason: "too_many_spans" }));
  const valid: DecodedSpan[] = [];
  for (const span of accepted) {
    if (!isValidTraceId(span.traceId) || !isValidSpanId(span.spanId)) {
      batchWarnings.push(`invalid_ids:${span.spanId || "empty"}`);
      rejectedGroups.push({ traceId: span.traceId || "", reason: "invalid_ids" });
      continue;
    }
    valid.push(span);
  }

  const byTrace = new Map<string, DecodedSpan[]>();
  for (const span of valid) {
    const list = byTrace.get(span.traceId) ?? [];
    list.push(span);
    byTrace.set(span.traceId, list);
  }
  if (byTrace.size > 1) batchWarnings.push("multiple_traces_in_batch");

  const traces: NormalizationResult[] = [];
  for (const [traceId, traceSpans] of byTrace.entries()) {
    traces.push(mapOneTrace(traceId, traceSpans, context, batchWarnings));
  }

  return { traces, batchWarnings, rejectedGroups };
}

/**
 * Maps OTLP spans into canonical TraceEvents.
 * Does not invent prompts, tokens, or topology that the source omitted.
 * A multi-trace batch is fully represented on `relatedTraces`; persistence
 * must persist every entry from `mapSpansToBatch`.
 */
export function mapSpansToNormalization(
  spans: DecodedSpan[],
  context: IngestionContext,
): NormalizationResult {
  const batch = mapSpansToBatch(spans, context);
  const primary = batch.traces[0];
  if (!primary) {
    return {
      adapterId: "otlp",
      adapterVersion: OTLP_ADAPTER_VERSION,
      sourceSchemaVersion: "otlp-trace-1.5.0",
      runId: otlpRunId(context.projectId, "empty"),
      workflowId: "otlp",
      summary: "OTLP batch with no valid traces",
      events: [],
      completeness: "partial",
      imported: Boolean(context.imported),
      warnings: [...batch.batchWarnings, "no_valid_traces"],
      unsupportedFields: [],
      source: { spanIds: [] },
      provenance: {
        source_adapter: "otlp",
        execution_completeness: "partial",
        replay_from_telemetry: false,
      },
      relatedTraces: [],
    };
  }
  return {
    ...primary,
    relatedTraces: batch.traces.slice(1),
    warnings: [...primary.warnings, ...(batch.traces.length > 1 ? [] : [])],
  };
}
