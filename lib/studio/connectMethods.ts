export type ConnectSupport = "verified" | "supported_with_prerequisites" | "experimental" | "planned";

/** How far this path is actually implemented in this repository. */
export type IntegrationAvailability =
  | "verified_native_adapter"
  | "verified_generic_sdk"
  | "verified_manual_rest"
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
  example?: string;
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

/**
 * Connection methods backed by this repository. Do not add package names or
 * endpoints that are not in the SDKs or docs.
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
      "@reeprov/client captures run lifecycle, model/tool boundaries, and checkpoints over HTTP. npm has 0.1.0-beta.1, which has no restorable checkpoints; install ./packages/client-typescript for those.",
    prerequisites: ["Node.js >= 20", "A Reeprov Studio instance", "A project-scoped ingest key"],
    documentationReference: "packages/client-typescript/README.md",
    exampleReference: "examples/connect/typescript-agent",
    verificationReference: "tests/s15/connectIngest.route.test.ts",
    install: "npm install @reeprov/client",
    env: ["REEPROV_URL", "REEPROV_INGEST_KEY", "REEPROV_PROJECT_ID", "REEPROV_WORKFLOW_ID"],
    example: `import { ReeprovClient } from "@reeprov/client";

const reeprov = new ReeprovClient({
  url: process.env.REEPROV_URL ?? "http://127.0.0.1:3000",
  ingestKey: process.env.REEPROV_INGEST_KEY!,
  projectId: "my-agent",
  workflowId: "main",
});

const run = await reeprov.startRun({ summary: "First captured run" });
await reeprov.completeRun({ run_id: run.run_id, summary: "Completed" });`,
  }),
  sdkMethod({
    id: "python",
    displayName: "Python SDK",
    transport: "sdk",
    supportedLanguages: ["python"],
    supportedEnvironments: ["local", "remote"],
    availability: "verified_generic_sdk",
    support: "supported_with_prerequisites",
    summary:
      "Official package name reeprov-client (ReeprovClient). In-repo install is pip install ./packages/client-python. Observation and checkpoint registration work; host-side Python replay is UNSUPPORTED_HOST_LANGUAGE.",
    prerequisites: [
      "Python >= 3.10",
      "Install from this repository (PyPI has only the older 0.1.0b1)",
      "A project-scoped ingest key",
    ],
    documentationReference: "packages/client-python/README.md",
    exampleReference: "examples/connect/python-agent",
    verificationReference: "packages/client-python/tests/test_client.py",
    install: "pip install ./packages/client-python",
    env: ["REEPROV_URL", "REEPROV_INGEST_KEY", "REEPROV_PROJECT_ID", "REEPROV_WORKFLOW_ID"],
    example: `from reeprov_client import ReeprovClient
import os

reeprov = ReeprovClient(
    url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
    ingest_key=os.environ["REEPROV_INGEST_KEY"],
    project_id="my-agent",
    workflow_id="main",
)
run_id = reeprov.start_run(summary="First captured run")
reeprov.complete_run(run_id=run_id, summary="Completed")`,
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
      "POST /api/runs/start, /api/traces/events, /api/traces/boundaries, /api/runs/complete with x-reeprov-key. Same contracts the SDKs use.",
    prerequisites: ["Any HTTP client", "A project-scoped ingest key"],
    documentationReference: "docs/INTEGRATION_GUIDE.md",
    exampleReference: "examples/connect/http-agent",
    verificationReference: "tests/s15/connectIngest.route.test.ts",
    install: "No SDK required. Authenticate with a project ingest key.",
    env: ["REEPROV_URL", "REEPROV_INGEST_KEY"],
    example: `curl -s -X POST "$REEPROV_URL/api/runs/start" \\
  -H "Content-Type: application/json" \\
  -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -d '{"project_id":"my-agent","workflow_id":"main","summary":"First captured run"}'`,
  }),
  sdkMethod({
    id: "otlp",
    displayName: "OpenTelemetry / OTLP",
    transport: "otlp",
    supportedLanguages: ["any"],
    supportedEnvironments: ["local", "remote"],
    availability: "experimental",
    support: "supported_with_prerequisites",
    summary:
      "OTLP/HTTP traces at /v1/traces (JSON and protobuf, gzip/deflate). Official Node @opentelemetry/exporter-trace-otlp-http is exercised in tests/s19. Python official exporter is an example (install opentelemetry-exporter-otlp-proto-http). gRPC, metrics and logs are unsupported. Telemetry is observation, not replay.",
    prerequisites: ["OpenTelemetry SDK exporter", "Project-scoped ingest key", "Do not put keys in exporter URLs"],
    documentationReference: "docs/integrations/opentelemetry.md",
    exampleReference: "examples/connect/otel-node",
    verificationReference: "tests/s19/otlp.official-exporter.test.ts",
    install: "Configure OTEL_EXPORTER_OTLP_TRACES_ENDPOINT to $REEPROV_URL/v1/traces",
    env: ["REEPROV_URL", "REEPROV_INGEST_KEY", "REEPROV_PROJECT_ID", "OTEL_EXPORTER_OTLP_HEADERS"],
    example: `export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$REEPROV_URL/v1/traces"
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL="http/json"
export OTEL_EXPORTER_OTLP_HEADERS="x-reeprov-key=$REEPROV_INGEST_KEY,x-reeprov-project-id=$REEPROV_PROJECT_ID"`,
  }),
  sdkMethod({
    id: "langgraph",
    displayName: "LangGraph adapter",
    transport: "sdk",
    supportedLanguages: ["python"],
    supportedEnvironments: ["local", "remote"],
    availability: "experimental",
    support: "experimental",
    summary:
      "Python callback adapter around a real LangGraph StateGraph. Local HTTP qualification is tests/s19/framework.http.test.ts when langgraph is installed. Default GitHub CI does not install langgraph. This is not LangGraph Studio. Checkpoint ids are metadata only and are not restorable in Reeprov.",
    prerequisites: ["langgraph", "reeprov-client from this repository", "Project ingest key"],
    documentationReference: "docs/integrations/langgraph.md",
    exampleReference: "examples/connect/langgraph-agent",
    verificationReference: "tests/s19/framework.http.test.ts",
    install: "pip install langgraph && pip install ./packages/client-python",
  }),
  sdkMethod({
    id: "openai-agents",
    displayName: "OpenAI Agents SDK adapter",
    transport: "sdk",
    supportedLanguages: ["python"],
    supportedEnvironments: ["local", "remote"],
    availability: "experimental",
    support: "experimental",
    summary:
      "TracingProcessor plus a local Runner qualification with ScriptedModel in tests/s19/framework.http.test.ts when openai-agents is installed. Default GitHub CI does not install that package. Paid OpenAI APIs are not required.",
    prerequisites: ["openai-agents", "reeprov-client", "Project ingest key"],
    documentationReference: "docs/integrations/openai-agents.md",
    exampleReference: "examples/connect/openai-agents-sdk",
    verificationReference: "tests/s19/framework.http.test.ts",
    install: "pip install openai-agents && pip install ./packages/client-python",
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
      "Same authenticated REST ingest contract as the SDKs. An n8n template is not proof of an executed n8n workflow. Hosted n8n remains unverified.",
    prerequisites: ["Any HTTP client", "Project ingest key"],
    documentationReference: "docs/integrations/webhook.md",
    exampleReference: "examples/connect/webhook-agent",
    verificationReference: "tests/s16/webhook.ingest.test.ts",
    install: "No SDK required. POST /api/runs/start then events then complete.",
    env: ["REEPROV_URL", "REEPROV_INGEST_KEY"],
  }),
  sdkMethod({
    id: "offline-import",
    displayName: "Offline execution artifact import",
    transport: "import",
    supportedLanguages: ["any"],
    supportedEnvironments: ["local"],
    availability: "experimental",
    support: "experimental",
    summary:
      "POST /api/ingest/import with JSON: canonical RunArtifact, OTLP traces, LangGraph export, or Reeprov events. Never executes code. Public demo rejects uploads.",
    prerequisites: ["Project ingest key", "JSON artifact under 2 MB"],
    documentationReference: "docs/integrations/artifact-import.md",
    exampleReference: "examples/connect/artifact-import",
    verificationReference: "tests/s16/import.test.ts",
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
      "No native adapter. Use the generic SDK, REST, webhook, or OTLP if the runtime already exports traces.",
    prerequisites: ["Use a verified generic SDK, REST, or OTLP path"],
    documentationReference: "docs/integrations/frameworks.md",
  }),
];

export const FRAMEWORK_COMPATIBILITY: FrameworkCompatibility[] = [
  {
    id: "custom-python",
    name: "Custom Python agent",
    languages: ["python"],
    availability: "verified_generic_sdk",
    notes: "Use reeprov-client from packages/client-python. Host replay of Python is unsupported.",
  },
  {
    id: "custom-typescript",
    name: "Custom TypeScript agent",
    languages: ["typescript"],
    availability: "verified_generic_sdk",
    notes: "Use @reeprov/client. Host replay requires a TypeScript host adapter.",
  },
  {
    id: "http-any",
    name: "HTTP-capable runtime",
    languages: ["any"],
    availability: "verified_manual_rest",
    notes: "POST the canonical ingest endpoints. No native SDK required.",
  },
  {
    id: "langgraph",
    name: "LangGraph",
    languages: ["python", "typescript"],
    availability: "experimental",
    notes: "Python ReeprovLangGraphHandler on a real StateGraph when langgraph is installed. Not LangGraph Studio. Checkpoint metadata is not restoration.",
  },
  {
    id: "crewai",
    name: "CrewAI",
    languages: ["python"],
    availability: "compatible_unverified",
    notes: "No native adapter. Manual SDK or REST instrumentation only.",
  },
  {
    id: "openai-agents",
    name: "OpenAI Agents SDK",
    languages: ["python", "typescript"],
    availability: "experimental",
    notes: "Python TracingProcessor interface only. Full Runner execution and TypeScript Agents SDK are unverified in default CI.",
  },
  {
    id: "claude-agent-sdk",
    name: "Claude Agent SDK",
    languages: ["python", "typescript"],
    availability: "compatible_unverified",
    notes: "No native adapter. Manual SDK or REST instrumentation only.",
  },
  {
    id: "n8n",
    name: "n8n",
    languages: ["any"],
    availability: "compatible_unverified",
    notes: "A template is not an executed n8n workflow. HTTP Request can POST REST ingest; hosted n8n is unverified.",
  },
  {
    id: "otlp-runtime",
    name: "OpenTelemetry exporters",
    languages: ["any"],
    availability: "compatible_unverified",
    notes: "OTLP/HTTP JSON and protobuf. Official Node exporter is tests/s19/otlp.official-exporter.test.ts. Official Python exporter is tests/s19/framework.http.test.ts when installed. gRPC/metrics/logs unsupported.",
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

export function methodSelectableForOnboarding(method: IntegrationMethod): boolean {
  return (
    method.availability === "verified_generic_sdk"
    || method.availability === "verified_manual_rest"
    || method.availability === "verified_native_adapter"
    || method.availability === "experimental"
  );
}
