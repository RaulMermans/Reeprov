export type ConnectSupport = "verified" | "supported_with_prerequisites" | "experimental" | "planned";

/** How far this path is actually implemented in this repository. */
export type IntegrationAvailability =
  | "verified_native_adapter"
  | "verified_generic_sdk"
  | "verified_manual_rest"
  | "verified_otlp"
  | "verified_import"
  | "compatible_unverified"
  | "experimental"
  | "planned"
  | "unsupported";

export interface IntegrationMethod {
  id: string;
  displayName: string;
  /** @deprecated use displayName — kept for Sprint 14 callers */
  name: string;
  transport: "sdk" | "http" | "otlp" | "import";
  supportedLanguages: string[];
  supportedEnvironments: string[];
  availability: IntegrationAvailability;
  support: ConnectSupport;
  summary: string;
  prerequisites: string[];
  documentationReference: string;
  exampleReference?: string;
  verificationReference?: string;
  install?: string;
  env?: string[];
  docsHref?: string;
  publicLiveCredentials: boolean;
}

export type ConnectMethod = IntegrationMethod;

export interface FrameworkCompatibility {
  id: string;
  name: string;
  languages: string[];
  availability: IntegrationAvailability;
  notes: string;
}

function sdkMethod(partial: Omit<IntegrationMethod, "name" | "docsHref" | "publicLiveCredentials">): IntegrationMethod {
  return {
    ...partial,
    name: partial.displayName,
    docsHref: partial.documentationReference,
    publicLiveCredentials: false,
  };
}

/** Proves every offered method from a clean install, in its own process, against the production server. */
const QUALIFICATION = "scripts/qualify-connectivity.mjs";
const STUDIO_ENV = ["REEPROV_URL", "REEPROV_INGEST_KEY", "REEPROV_PROJECT_ID"];

/**
 * Connection methods backed by this repository. A method is offered only when
 * the connectivity qualification covers it: that script runs the install
 * command and the snippet shown to the user, with the versions named here.
 */
export const CONNECT_METHODS: IntegrationMethod[] = [
  sdkMethod({
    id: "typescript",
    displayName: "TypeScript / JavaScript SDK",
    transport: "sdk",
    supportedLanguages: ["typescript", "javascript"],
    supportedEnvironments: ["node", "local", "remote"],
    availability: "verified_generic_sdk",
    support: "verified",
    summary:
      "@reeprov/client records runs, model calls and tool calls over HTTP. npm has 0.1.0-beta.1. Restorable checkpoints, host replay and delivery acknowledgements need 0.2.0-beta.1 from packages/client-typescript, which is not published.",
    prerequisites: ["Node.js 20 or newer", "Project ingest key"],
    documentationReference: "packages/client-typescript/README.md",
    exampleReference: "examples/connect/typescript-agent",
    verificationReference: QUALIFICATION,
    install: "npm install @reeprov/client",
    env: [...STUDIO_ENV, "REEPROV_WORKFLOW_ID"],
  }),
  sdkMethod({
    id: "python",
    displayName: "Python SDK",
    transport: "sdk",
    supportedLanguages: ["python"],
    supportedEnvironments: ["local", "remote"],
    availability: "verified_generic_sdk",
    support: "verified",
    summary:
      "reeprov-client records runs, model calls and tool calls over HTTP. PyPI has 0.1.0b1. Checkpoint registration and delivery acknowledgements need 0.2.0b1 from packages/client-python, which is not published. Python agents cannot be replayed on the host.",
    prerequisites: ["Python 3.10 or newer", "Project ingest key"],
    documentationReference: "packages/client-python/README.md",
    exampleReference: "examples/connect/python-agent",
    verificationReference: QUALIFICATION,
    install: "pip install reeprov-client",
    env: [...STUDIO_ENV, "REEPROV_WORKFLOW_ID"],
  }),
  sdkMethod({
    id: "rest",
    displayName: "HTTP / REST ingestion",
    transport: "http",
    supportedLanguages: ["any"],
    supportedEnvironments: ["local", "remote", "http-capable"],
    availability: "verified_manual_rest",
    support: "verified",
    summary:
      "POST /api/runs/start, /api/traces/events, /api/traces/boundaries and /api/runs/complete with the x-reeprov-key header. The SDKs use the same endpoints.",
    prerequisites: ["Any HTTP client", "Project ingest key"],
    documentationReference: "docs/INTEGRATION_GUIDE.md",
    exampleReference: "examples/connect/http-agent",
    verificationReference: QUALIFICATION,
    install: "No SDK needed",
    env: STUDIO_ENV,
  }),
  sdkMethod({
    id: "otlp",
    displayName: "OpenTelemetry / OTLP",
    transport: "otlp",
    supportedLanguages: ["any"],
    supportedEnvironments: ["local", "remote"],
    availability: "verified_otlp",
    support: "verified",
    summary:
      "OTLP/HTTP traces at /v1/traces, JSON or protobuf, plain, gzip or deflate. Verified with the official Node and Python exporters. gRPC, metrics and logs are not supported. Traces are observation, not replay.",
    prerequisites: ["An OpenTelemetry SDK with an OTLP/HTTP trace exporter", "Project ingest key"],
    documentationReference: "docs/integrations/opentelemetry.md",
    exampleReference: "examples/connect/otel-node",
    verificationReference: QUALIFICATION,
    install: "npm install @opentelemetry/api@1.9.1 @opentelemetry/sdk-trace-node@1.30.1 @opentelemetry/exporter-trace-otlp-http@0.57.2",
    env: [...STUDIO_ENV, "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "OTEL_EXPORTER_OTLP_HEADERS"],
  }),
  sdkMethod({
    id: "langgraph",
    displayName: "LangGraph adapter",
    transport: "sdk",
    supportedLanguages: ["python"],
    supportedEnvironments: ["local", "remote"],
    availability: "verified_native_adapter",
    support: "verified",
    summary:
      "A callback handler for LangGraph in Python: nodes and their hierarchy, model calls, tool calls, errors and completion. Verified with langgraph 1.3.6, which needs Python 3.11 or newer. Checkpoints are recorded as reached, never as restorable. Observation, not replay.",
    prerequisites: ["Python 3.11 or newer", "The adapter file from the example directory", "Project ingest key"],
    documentationReference: "docs/integrations/langgraph.md",
    exampleReference: "examples/connect/langgraph-agent",
    verificationReference: QUALIFICATION,
    install: "pip install reeprov-client langgraph==1.3.6 langchain-core==1.9.6",
    env: STUDIO_ENV,
  }),
  sdkMethod({
    id: "openai-agents",
    displayName: "OpenAI Agents SDK adapter",
    transport: "sdk",
    supportedLanguages: ["python"],
    supportedEnvironments: ["local", "remote"],
    availability: "verified_native_adapter",
    support: "verified",
    summary:
      "A tracing processor for the OpenAI Agents SDK in Python: agents, tool calls, handoffs, nested agents, errors and completion. Verified with openai-agents 0.30.0 and a scripted model, not with the OpenAI API. Observation, not replay.",
    prerequisites: ["Python 3.10 or newer", "The adapter file from the example directory", "Project ingest key"],
    documentationReference: "docs/integrations/openai-agents.md",
    exampleReference: "examples/connect/openai-agents-sdk",
    verificationReference: QUALIFICATION,
    install: "pip install reeprov-client openai-agents==0.30.0",
    env: STUDIO_ENV,
  }),
  sdkMethod({
    id: "webhook",
    displayName: "Webhook / low-code HTTP",
    transport: "http",
    supportedLanguages: ["any"],
    supportedEnvironments: ["remote", "http-capable"],
    availability: "verified_manual_rest",
    support: "verified",
    summary:
      "The REST endpoints, called from any tool that can send an HTTP request. A repeated event_id is stored once. The n8n template in the example directory was never run in n8n.",
    prerequisites: ["Any HTTP client", "Project ingest key"],
    documentationReference: "docs/integrations/webhook.md",
    exampleReference: "examples/connect/webhook-agent",
    verificationReference: QUALIFICATION,
    install: "No SDK needed",
    env: STUDIO_ENV,
  }),
  sdkMethod({
    id: "offline-import",
    displayName: "Offline execution artifact import",
    transport: "import",
    supportedLanguages: ["any"],
    supportedEnvironments: ["local"],
    availability: "verified_import",
    support: "verified",
    summary:
      "POST /api/ingest/import with one JSON file up to 2 MB: a Reeprov run artifact, Reeprov events, OTLP traces, or an export of the LangGraph or OpenAI Agents adapter. Nothing in the file is executed. An import is as trustworthy as whoever made the file.",
    prerequisites: ["A JSON export", "Project ingest key"],
    documentationReference: "docs/integrations/artifact-import.md",
    exampleReference: "examples/connect/artifact-import",
    verificationReference: QUALIFICATION,
    install: "No SDK needed",
    env: STUDIO_ENV,
  }),
  sdkMethod({
    id: "framework-generic",
    displayName: "CrewAI, Claude Agent SDK, n8n, other frameworks",
    transport: "sdk",
    supportedLanguages: ["python", "typescript", "any"],
    supportedEnvironments: ["local", "remote"],
    availability: "compatible_unverified",
    support: "planned",
    summary:
      "No adapter exists and nothing was tested with these frameworks. Call an SDK or REST from your own code, or send OTLP if the framework already exports traces.",
    prerequisites: ["One of the verified methods"],
    documentationReference: "docs/integrations/frameworks.md",
  }),
];

export const FRAMEWORK_COMPATIBILITY: FrameworkCompatibility[] = [
  {
    id: "custom-python",
    name: "Custom Python agent",
    languages: ["python"],
    availability: "verified_generic_sdk",
    notes: "Use reeprov-client. Python agents cannot be replayed on the host.",
  },
  {
    id: "custom-typescript",
    name: "Custom TypeScript agent",
    languages: ["typescript"],
    availability: "verified_generic_sdk",
    notes: "Use @reeprov/client. Host replay needs a host adapter and the unpublished 0.2.0-beta.1.",
  },
  {
    id: "http-any",
    name: "HTTP-capable runtime",
    languages: ["any"],
    availability: "verified_manual_rest",
    notes: "POST to the ingest endpoints. No SDK needed.",
  },
  {
    id: "langgraph",
    name: "LangGraph",
    languages: ["python"],
    availability: "verified_native_adapter",
    notes: "Python only, verified with langgraph 1.3.6 on Python 3.11 or newer. LangGraph.js and LangGraph Studio are untested. Checkpoints cannot be restored by Reeprov.",
  },
  {
    id: "crewai",
    name: "CrewAI",
    languages: ["python"],
    availability: "compatible_unverified",
    notes: "No adapter, not tested. Call the Python SDK or REST from your own code.",
  },
  {
    id: "openai-agents",
    name: "OpenAI Agents SDK",
    languages: ["python"],
    availability: "verified_native_adapter",
    notes: "Python only, verified with openai-agents 0.30.0 and a scripted model. The TypeScript Agents SDK is untested.",
  },
  {
    id: "claude-agent-sdk",
    name: "Claude Agent SDK",
    languages: ["python", "typescript"],
    availability: "compatible_unverified",
    notes: "No adapter, not tested. Call an SDK or REST from your own code.",
  },
  {
    id: "n8n",
    name: "n8n",
    languages: ["any"],
    availability: "compatible_unverified",
    notes: "Not tested. Its HTTP Request node can call the REST endpoints; the template in the examples was never run in n8n.",
  },
  {
    id: "otlp-runtime",
    name: "OpenTelemetry exporters",
    languages: ["any"],
    availability: "verified_otlp",
    notes: "OTLP/HTTP traces, verified with the official Node and Python exporters. gRPC, metrics and logs are not supported.",
  },
];

export function connectMethodById(id: string): IntegrationMethod | undefined {
  return CONNECT_METHODS.find((method) => method.id === id);
}

export function supportLabel(support: ConnectSupport): string {
  if (support === "verified") return "Verified";
  if (support === "supported_with_prerequisites") return "Supported with prerequisites";
  if (support === "experimental") return "Experimental";
  return "Planned";
}

export function availabilityLabel(availability: IntegrationAvailability): string {
  switch (availability) {
    case "verified_native_adapter":
      return "Verified native adapter";
    case "verified_generic_sdk":
      return "Verified generic SDK";
    case "verified_manual_rest":
      return "Verified manual REST";
    case "verified_otlp":
      return "Verified OTLP/HTTP";
    case "verified_import":
      return "Verified import";
    case "compatible_unverified":
      return "Compatible in principle, unverified";
    case "unsupported":
      return "Unsupported";
    case "experimental":
      return "Experimental";
    default:
      return "Planned";
  }
}

/** Only what the connectivity qualification proves is offered; the rest is information. */
export function methodSelectableForOnboarding(method: IntegrationMethod): boolean {
  return method.availability.startsWith("verified_");
}
