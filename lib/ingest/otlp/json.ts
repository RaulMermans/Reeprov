import { flattenKeyValues, type AttrMap } from "./attributes";

export interface DecodedSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  attributes: AttrMap;
  resource: AttrMap;
  scope: { name?: string; version?: string };
  status?: { code?: number; message?: string };
  events: Array<{ name: string; timeUnixNano?: string; attributes: AttrMap }>;
  links: Array<{ traceId?: string; spanId?: string }>;
}

export interface DecodedTraceBatch {
  spans: DecodedSpan[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function nano(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") return String(value);
  return undefined;
}

export function decodeOtlpJson(payload: unknown): DecodedTraceBatch {
  const root = asRecord(payload) ?? {};
  const resourceSpans = (root["resourceSpans"] ?? root["resource_spans"]) as unknown;
  if (!Array.isArray(resourceSpans)) {
    throw new Error("OTLP JSON must include resourceSpans");
  }
  const spans: DecodedSpan[] = [];
  for (const rs of resourceSpans) {
    const resourceNode = asRecord(rs);
    const resource = flattenKeyValues(
      (asRecord(resourceNode?.["resource"])?.["attributes"] as never) ?? [],
    );
    const scopeSpans = (resourceNode?.["scopeSpans"] ?? resourceNode?.["scope_spans"]) as unknown;
    if (!Array.isArray(scopeSpans)) continue;
    for (const ss of scopeSpans) {
      const scopeNode = asRecord(ss);
      const scopeRaw = asRecord(scopeNode?.["scope"]);
      const scope = {
        name: typeof scopeRaw?.["name"] === "string" ? scopeRaw["name"] : undefined,
        version: typeof scopeRaw?.["version"] === "string" ? scopeRaw["version"] : undefined,
      };
      const rawSpans = scopeNode?.["spans"];
      if (!Array.isArray(rawSpans)) continue;
      for (const raw of rawSpans) {
        const s = asRecord(raw);
        if (!s) continue;
        const eventsRaw = Array.isArray(s["events"]) ? s["events"] : [];
        const linksRaw = Array.isArray(s["links"]) ? s["links"] : [];
        spans.push({
          traceId: String(s["traceId"] ?? s["trace_id"] ?? ""),
          spanId: String(s["spanId"] ?? s["span_id"] ?? ""),
          parentSpanId: s["parentSpanId"] || s["parent_span_id"]
            ? String(s["parentSpanId"] ?? s["parent_span_id"])
            : undefined,
          name: String(s["name"] ?? ""),
          kind: typeof s["kind"] === "number" ? s["kind"] : Number(s["kind"] ?? 0),
          startTimeUnixNano: nano(s["startTimeUnixNano"] ?? s["start_time_unix_nano"]),
          endTimeUnixNano: nano(s["endTimeUnixNano"] ?? s["end_time_unix_nano"]),
          attributes: flattenKeyValues((s["attributes"] as never) ?? []),
          resource,
          scope,
          status: asRecord(s["status"])
            ? {
                code: typeof asRecord(s["status"])!["code"] === "number"
                  ? asRecord(s["status"])!["code"] as number
                  : Number(asRecord(s["status"])!["code"] ?? 0),
                message: typeof asRecord(s["status"])!["message"] === "string"
                  ? asRecord(s["status"])!["message"] as string
                  : undefined,
              }
            : undefined,
          events: eventsRaw.map((ev) => {
            const e = asRecord(ev) ?? {};
            return {
              name: String(e["name"] ?? ""),
              timeUnixNano: nano(e["timeUnixNano"] ?? e["time_unix_nano"]),
              attributes: flattenKeyValues((e["attributes"] as never) ?? []),
            };
          }),
          links: linksRaw.map((link) => {
            const l = asRecord(link) ?? {};
            return {
              traceId: l["traceId"] || l["trace_id"] ? String(l["traceId"] ?? l["trace_id"]) : undefined,
              spanId: l["spanId"] || l["span_id"] ? String(l["spanId"] ?? l["span_id"]) : undefined,
            };
          }),
        });
      }
    }
  }
  return { spans };
}
