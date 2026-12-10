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
      "Official npm package @reeprov/client. Captures run lifecycle, model/tool boundaries, and checkpoints over HTTP.",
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
      "Install from this repository (PyPI is not published)",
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
    id: "framework-generic",
    displayName: "LangGraph, CrewAI, OpenAI Agents, Claude Agent SDK, n8n",
    transport: "sdk",
    supportedLanguages: ["python", "typescript", "any"],
    supportedEnvironments: ["local", "remote"],
    availability: "compatible_unverified",
    support: "planned",
    summary:
      "No first-party framework adapters in this repository. Those runtimes can still emit evidence today through the TypeScript, Python, or REST clients. Dedicated adapters are deferred to later sprints.",
    prerequisites: ["Use a verified generic SDK or REST path", "Manual instrumentation of start/complete and boundaries"],
    documentationReference: "docs/integrations/frameworks.md",
  }),
  sdkMethod({
    id: "otlp",
    displayName: "OpenTelemetry / OTLP",
    transport: "otlp",
    supportedLanguages: ["any"],
    supportedEnvironments: ["local", "remote"],
    availability: "planned",
    support: "planned",
    summary: "No OTLP receiver is implemented. Do not configure an OTLP exporter toward this Studio yet.",
    prerequisites: ["Sprint 16 receiver"],
    documentationReference: "docs/product/integration-capability-matrix.md",
  }),
  sdkMethod({
    id: "webhook",
    displayName: "Webhooks",
    transport: "http",
    supportedLanguages: ["any"],
    supportedEnvironments: ["remote"],
    availability: "planned",
    support: "planned",
    summary: "No generic webhook ingest path is implemented.",
    prerequisites: ["Not implemented"],
    documentationReference: "docs/product/integration-capability-matrix.md",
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
      "Fixture import exists for Studio/demo seeding. It is not a universal offline importer for arbitrary agent logs.",
    prerequisites: ["Studio/demo fixture format only"],
    documentationReference: "docs/product/integration-capability-matrix.md",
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
    availability: "compatible_unverified",
    notes: "No native adapter. Manual SDK or REST instrumentation only.",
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
    availability: "compatible_unverified",
    notes: "No native adapter. Manual SDK or REST instrumentation only.",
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
    notes: "HTTP nodes can POST ingest events. Unverified in this repository.",
  },
  {
    id: "otlp-runtime",
    name: "OpenTelemetry exporters",
    languages: ["any"],
    availability: "planned",
    notes: "No OTLP receiver. Sprint 16.",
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
  return method.availability === "verified_generic_sdk" || method.availability === "verified_manual_rest";
}
