#!/usr/bin/env node
/**
 * Sends one parent/child GenAI trace through OTLP/HTTP JSON.
 * Official SDKs use the same path with:
 *   OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=$REEPROV_URL/v1/traces
 *   OTEL_EXPORTER_OTLP_HEADERS=x-reeprov-key=...,x-reeprov-project-id=...
 */
const url = process.env.REEPROV_URL ?? "http://127.0.0.1:3000";
const key = process.env.REEPROV_INGEST_KEY;
const project = process.env.REEPROV_PROJECT_ID ?? "otlp-agent";
if (!key) {
  console.error("REEPROV_INGEST_KEY is required");
  process.exit(1);
}

const traceId = "ffffffffffffffffffffffffffffffff";
const root = "1111111111111111";
const child = "2222222222222222";
const nano = BigInt(Date.now()) * 1_000_000n;

const body = {
  resourceSpans: [{
    resource: { attributes: [{ key: "service.name", value: { stringValue: "otlp-agent" } }] },
    scopeSpans: [{
      scope: { name: "example", version: "1.0.0" },
      spans: [
        {
          traceId, spanId: root, name: "invoke_agent", kind: 1,
          startTimeUnixNano: String(nano), endTimeUnixNano: String(nano + 2_000_000n),
          attributes: [{ key: "gen_ai.operation.name", value: { stringValue: "invoke_agent" } }],
        },
        {
          traceId, spanId: child, parentSpanId: root, name: "chat", kind: 3,
          startTimeUnixNano: String(nano + 500_000n), endTimeUnixNano: String(nano + 1_500_000n),
          attributes: [
            { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
            { key: "gen_ai.request.model", value: { stringValue: "mock-model" } },
            { key: "gen_ai.usage.input_tokens", value: { intValue: "8" } },
          ],
        },
      ],
    }],
  }],
};

const res = await fetch(`${url.replace(/\/$/, "")}/v1/traces`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-reeprov-key": key,
    "x-reeprov-project-id": project,
  },
  body: JSON.stringify(body),
});
if (!res.ok) {
  console.error(await res.text());
  process.exit(1);
}
console.log(`otlp_${project}_${traceId}`);
