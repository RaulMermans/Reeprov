#!/usr/bin/env node
/**
 * Official @opentelemetry/exporter-trace-otlp-http (OTLP/HTTP JSON).
 * Sends two traces in one exporter flush: a partial parent/child GenAI trace
 * and a completed sibling trace.
 */
import { trace, SpanStatusCode } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

const url = (process.env.REEPROV_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const key = process.env.REEPROV_INGEST_KEY;
const project = process.env.REEPROV_PROJECT_ID ?? "otel-node";
if (!key) {
  console.error("REEPROV_INGEST_KEY is required");
  process.exit(1);
}

const exporter = new OTLPTraceExporter({
  url: `${url}/v1/traces`,
  headers: {
    "x-reeprov-key": key,
    "x-reeprov-project-id": project,
  },
  timeoutMillis: 15_000,
});
const provider = new NodeTracerProvider();
provider.addSpanProcessor(new BatchSpanProcessor(exporter, {
  scheduledDelayMillis: 60_000,
  maxExportBatchSize: 64,
}));
provider.register();
const tracer = trace.getTracer("reeprov-official-otel", "1.0.0");

function parentChild(name, complete) {
  tracer.startActiveSpan(name, {
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.id": "otel-node-agent",
      "gen_ai.agent.name": "OTLP Node agent",
      ...(complete ? { "reeprov.execution.complete": true } : {}),
    },
  }, (root) => {
    tracer.startActiveSpan("chat", {
      attributes: {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": "mock-model",
        "gen_ai.usage.input_tokens": 8,
        "gen_ai.usage.output_tokens": 3,
      },
    }, (child) => {
      child.setStatus({ code: SpanStatusCode.OK });
      child.end();
    });
    for (const tool of ["lookup_account", "page_on_call"]) {
      tracer.startActiveSpan(tool, {
        attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": tool },
      }, (child) => {
        if (tool === "page_on_call") child.setStatus({ code: SpanStatusCode.ERROR, message: "pager unavailable" });
        child.end();
      });
    }
    root.end();
  });
}

parentChild("invoke_agent_partial", false);
parentChild("invoke_agent_complete", true);

await provider.shutdown();
console.log(JSON.stringify({ ok: true, project, exporter: "@opentelemetry/exporter-trace-otlp-http" }));
