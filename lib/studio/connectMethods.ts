export type ConnectSupport = "verified" | "supported_with_prerequisites" | "experimental" | "planned";

export interface ConnectMethod {
  id: string;
  name: string;
  support: ConnectSupport;
  summary: string;
  install?: string;
  env?: string[];
  example?: string;
  docsHref?: string;
  publicLiveCredentials: boolean;
}

/**
 * Connection methods backed by this repository. Do not add package names or
 * endpoints that are not in the SDKs or docs.
 */
export const CONNECT_METHODS: ConnectMethod[] = [
  {
    id: "typescript",
    name: "TypeScript / JavaScript SDK",
    support: "verified",
    summary: "Official npm package @reeprov/client. Captures run lifecycle, model/tool boundaries, and checkpoints over HTTP.",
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
    docsHref: "/docs via repository: packages/client-typescript/README.md",
    publicLiveCredentials: false,
  },
  {
    id: "python",
    name: "Python SDK",
    support: "supported_with_prerequisites",
    summary: "Official package name reeprov-client (ReeprovClient). In-repo install is pip install ./packages/client-python. Observation and checkpoint registration work; host-side Python replay is UNSUPPORTED_HOST_LANGUAGE.",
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
    docsHref: "packages/client-python/README.md",
    publicLiveCredentials: false,
  },
  {
    id: "rest",
    name: "HTTP / REST ingestion",
    support: "verified",
    summary: "POST /api/runs/start, /api/traces/events, /api/traces/boundaries, /api/runs/complete with x-reeprov-key. Same contracts the SDKs use.",
    install: "No SDK required. Authenticate with a project ingest key.",
    env: ["REEPROV_URL", "REEPROV_INGEST_KEY"],
    example: `curl -s -X POST "$REEPROV_URL/api/runs/start" \\
  -H "Content-Type: application/json" \\
  -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -d '{"project_id":"my-agent","workflow_id":"main","summary":"First captured run"}'`,
    docsHref: "docs/INTEGRATION_GUIDE.md",
    publicLiveCredentials: false,
  },
  {
    id: "framework-generic",
    name: "LangGraph, CrewAI, OpenAI Agents, Claude Agent SDK, n8n",
    support: "planned",
    summary: "No first-party framework adapters in this repository. Those runtimes can still emit evidence today through the TypeScript, Python, or REST clients. Dedicated adapters are deferred to later sprints.",
    publicLiveCredentials: false,
  },
  {
    id: "otlp",
    name: "OpenTelemetry / OTLP",
    support: "planned",
    summary: "No OTLP receiver is implemented. Do not configure an OTLP exporter toward this Studio yet.",
    publicLiveCredentials: false,
  },
  {
    id: "webhook",
    name: "Webhooks",
    support: "planned",
    summary: "No generic webhook ingest path is implemented.",
    publicLiveCredentials: false,
  },
  {
    id: "offline-import",
    name: "Offline execution artifact import",
    support: "experimental",
    summary: "Fixture import exists for Studio/demo seeding. It is not a universal offline importer for arbitrary agent logs.",
    publicLiveCredentials: false,
  },
];

export function connectMethodById(id: string): ConnectMethod | undefined {
  return CONNECT_METHODS.find((method) => method.id === id);
}

export function supportLabel(support: ConnectSupport): string {
  if (support === "verified") return "Verified";
  if (support === "supported_with_prerequisites") return "Supported with prerequisites";
  if (support === "experimental") return "Experimental";
  return "Planned";
}
