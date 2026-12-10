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

export function eventFingerprint(event: { event_type: string; timestamp: string; node_id?: string }): string {
  return `${event.event_type}|${event.timestamp}|${event.node_id ?? ""}`;
}
