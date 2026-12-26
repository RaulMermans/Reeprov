import { canonicalJsonStringify } from "@/lib/core/capture/hashing";
import type { TraceEvent } from "@/lib/proof-layer/schemas";

/** Stable run ids: project-scoped, filesystem-safe, collision-resistant across projects. */
export function otlpRunId(projectId: string, traceId: string): string {
  const project = projectId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80) || "project";
  const trace = traceId.replace(/[^a-fA-F0-9]/g, "").toLowerCase().slice(0, 32);
  return `otlp_${project}_${trace}`;
}

export function eventIdForSpan(traceId: string, spanId: string, suffix: string): string {
  return `otlp:${traceId.toLowerCase()}:${spanId.toLowerCase()}:${suffix}`;
}

export function isValidTraceId(id: string): boolean {
  return /^[0-9a-fA-F]{32}$/.test(id) && !/^0+$/.test(id);
}

export function isValidSpanId(id: string): boolean {
  return /^[0-9a-fA-F]{16}$/.test(id) && !/^0+$/.test(id);
}

/**
 * Identity of an event's content. Two events with one id are a duplicate only
 * when this matches; otherwise the second one contradicts stored evidence.
 * Numbers are compared at the precision every backend keeps.
 */
export function eventFingerprint(event: TraceEvent): string {
  return canonicalJsonStringify({
    type: event.event_type,
    timestamp: new Date(event.timestamp).toISOString(),
    node: event.node_id,
    agent: event.agent_id,
    parent: event.parent_event_id,
    status: event.status,
    input: event.input_summary,
    output: event.output_summary,
    duration: event.duration_ms === undefined ? undefined : Math.round(event.duration_ms),
    cost: event.cost_usd?.toFixed(6),
    metadata: event.metadata,
  });
}
