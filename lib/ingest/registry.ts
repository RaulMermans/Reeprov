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
    frameworkVersions: ["OpenTelemetry SDK exporters OTLP/HTTP JSON and protobuf"],
    authentication: "project_ingest_key",
    verification: "compatible_unverified",
    limitations: [
      "OTLP/gRPC, metrics, and logs are not implemented",
      "Receiver implementation is not official exporter qualification",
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
    frameworkVersions: ["langgraph>=0.2 (Python)"],
    authentication: "project_ingest_key",
    verification: "experimental",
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
    frameworkVersions: ["openai-agents Python tracing processor"],
    authentication: "project_ingest_key",
    verification: "experimental",
    limitations: [
      "Uses the public TracingProcessor interface; no custom orchestrator",
      "Processor interface compatibility does not prove full Runner execution",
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
