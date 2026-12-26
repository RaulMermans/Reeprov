import type { AdapterRegistryEntry, IngestionAdapter } from "./types";
import { otlpAdapter } from "./adapters/otlp";
import { langgraphAdapter } from "./adapters/langgraph";
import { openaiAgentsAdapter } from "./adapters/openaiAgents";

const restPassthrough: IngestionAdapter = {
  id: "rest",
  version: "1.0.0",
  validate: () => ({ ok: true, errors: [] }),
  normalize: () => {
    throw new Error("REST ingest uses /api/runs and /api/traces directly");
  },
  describeCapabilities: () => ({
    observation: true,
    modelSpans: true,
    toolSpans: true,
    replayFromTelemetry: false,
    checkpointRestore: false,
  }),
};

export const INGESTION_ADAPTERS: AdapterRegistryEntry[] = [
  {
    id: "otlp",
    version: otlpAdapter.version,
    transport: "otlp_http",
    sourceFormat: "otlp_traces",
    schemaVersions: ["otlp-1.5.0"],
    frameworkVersions: ["@opentelemetry/exporter-trace-otlp-http 0.57.2 (JSON)", "opentelemetry-exporter-otlp-proto-http 1.46.2 (protobuf)"],
    authentication: "project_ingest_key",
    verification: "verified",
    limitations: [
      "OTLP/gRPC, metrics, and logs are not implemented",
      "A span batch does not complete a run unless reeprov.execution.complete is set",
      "Telemetry is not recorded replay",
    ],
    adapter: otlpAdapter,
  },
  {
    id: "langgraph",
    version: langgraphAdapter.version,
    transport: "sdk",
    sourceFormat: "reeprov-langgraph-1.0.0",
    schemaVersions: ["reeprov-langgraph-1.0.0"],
    frameworkVersions: ["langgraph 1.3.6 (Python)"],
    authentication: "project_ingest_key",
    verification: "verified",
    limitations: [
      "Checkpoint ids are metadata only; restoration is deferred",
      "Host replay is not granted from graph observation",
      "LangGraph Studio end-to-end integration is not qualified",
    ],
    adapter: langgraphAdapter,
  },
  {
    id: "openai-agents",
    version: openaiAgentsAdapter.version,
    transport: "sdk",
    sourceFormat: "reeprov-openai-agents-1.0.0",
    schemaVersions: ["reeprov-openai-agents-1.0.0"],
    frameworkVersions: ["openai-agents 0.30.0 (Python)"],
    authentication: "project_ingest_key",
    verification: "verified",
    limitations: [
      "Verified with a scripted model, not with the OpenAI API",
      "The TypeScript Agents SDK is not supported",
    ],
    adapter: openaiAgentsAdapter,
  },
  {
    id: "webhook",
    version: "1.0.0",
    transport: "webhook",
    sourceFormat: "reeprov_rest_events",
    schemaVersions: ["traceEventSchema"],
    frameworkVersions: ["any HTTP client, n8n HTTP Request node"],
    authentication: "project_ingest_key",
    verification: "verified",
    limitations: ["Same contract as REST ingest; an n8n template is not an executed n8n workflow"],
    adapter: restPassthrough,
  },
  {
    id: "rest",
    version: "1.0.0",
    transport: "rest",
    sourceFormat: "reeprov_rest_events",
    schemaVersions: ["traceEventSchema"],
    frameworkVersions: ["any"],
    authentication: "project_ingest_key",
    verification: "verified",
    limitations: [],
    adapter: restPassthrough,
  },
];

export function getIngestionAdapter(id: string): AdapterRegistryEntry | undefined {
  return INGESTION_ADAPTERS.find((entry) => entry.id === id);
}
