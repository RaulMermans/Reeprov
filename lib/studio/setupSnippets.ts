import { connectMethodById } from "./connectMethods";
import type { ProjectLanguage } from "@/lib/projects/projectTypes";

export interface SetupSnippetInput {
  language: ProjectLanguage;
  projectId: string;
  projectName: string;
  endpoint: string;
  ingestKey: string;
  demoMode?: boolean;
  methodId?: string;
}

export const DEMO_INGEST_KEY_PLACEHOLDER = "ree_live_<not_issued_in_public_demo>";

export function languageToMethodId(language: ProjectLanguage): "typescript" | "python" | "rest" {
  if (language === "python") return "python";
  if (language === "other") return "rest";
  return "typescript";
}

export function buildEnvBlock(input: SetupSnippetInput): string {
  const key = input.demoMode ? DEMO_INGEST_KEY_PLACEHOLDER : input.ingestKey;
  return [
    `export REEPROV_URL="${input.endpoint}"`,
    `export REEPROV_PROJECT_ID="${input.projectId || "my-agent-project"}"`,
    `export REEPROV_INGEST_KEY="${key}"`,
    `export REEPROV_WORKFLOW_ID="main"`,
  ].join("\n");
}

const post = (path: string, body: string) => `curl -sS --fail-with-body -X POST "$REEPROV_URL${path}" \\
  -H "content-type: application/json" -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -d @- <<JSON
${body}
JSON`;

const startRun = (runId: string) =>
  `RUN_ID="${runId}-$(date +%s)"

${post("/api/runs/start", `{
  "run_id": "$RUN_ID",
  "project_id": "$REEPROV_PROJECT_ID",
  "project_name": "$REEPROV_PROJECT_ID",
  "workflow_id": "main",
  "summary": "First captured run"
}`)}`;

const TOOL_EVENT = post("/api/traces/events", `{
  "events": [{
    "event_id": "$RUN_ID-tool",
    "run_id": "$RUN_ID",
    "workflow_id": "main",
    "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "event_type": "tool_call_completed",
    "status": "completed",
    "metadata": { "tool_name": "lookup_account" }
  }]
}`);

const COMPLETE_RUN = post("/api/runs/complete", `{ "run_id": "$RUN_ID", "summary": "Completed" }`);

const adapterExample = (framework: string, directory: string, adapter: string) =>
  `# From ${directory} in the Reeprov repository, copy into this directory:
#   ${adapter}  the adapter, for your own ${framework} code
#   run.py  a sample agent with a scripted model
python run.py`;

const SCRIPTS: Record<string, string> = {
  typescript: `cat > agent.mjs <<'EOF'
import { ReeprovClient } from "@reeprov/client";

const reeprov = new ReeprovClient(); // Reads the REEPROV_ variables.

const { run_id } = await reeprov.startRun({ summary: "First captured run" });
try {
  await reeprov.toolCallCompleted({
    run_id,
    tool_name: "lookup_account",
    arguments: { account: "acct-1" },
    output: { active: true },
    permission_class: "read_only",
  });
  await reeprov.completeRun({ run_id, summary: "Completed" });
} catch (error) {
  await reeprov.failRun({ run_id, error_summary: String(error) });
  throw error;
}
EOF
node agent.mjs`,

  python: `cat > agent.py <<'EOF'
from reeprov_client import ReeprovClient

reeprov = ReeprovClient()  # Reads the REEPROV_ variables.

run_id = reeprov.start_run(summary="First captured run")
try:
    reeprov.tool_call_completed(
        run_id=run_id,
        tool_name="lookup_account",
        arguments={"account": "acct-1"},
        output={"active": True},
        permission_class="read_only",
    )
    reeprov.complete_run(run_id=run_id, summary="Completed")
except Exception as error:
    reeprov.fail_run(run_id=run_id, error_summary=str(error))
    raise
EOF
python agent.py`,

  rest: `${startRun("$REEPROV_PROJECT_ID")}

# The event is what you see in the trace.
${TOOL_EVENT}

# The boundary adds the exact input and output.
${post("/api/traces/boundaries", `{
  "boundaries": [{
    "runId": "$RUN_ID",
    "boundaryId": "$RUN_ID-0",
    "sequenceIndex": 0,
    "boundaryType": "tool_call",
    "name": "lookup_account",
    "input": { "account": "acct-1" },
    "output": { "active": true },
    "declaredSideEffectClass": "read_only"
  }]
}`)}

${COMPLETE_RUN}`,

  webhook: `${startRun("webhook")}

# Sending the same event_id again changes nothing.
${TOOL_EVENT}

${COMPLETE_RUN}`,

  otlp: `# Any OpenTelemetry SDK reads these. Never put the key in the URL.
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT="$REEPROV_URL/v1/traces"
export OTEL_EXPORTER_OTLP_HEADERS="x-reeprov-key=$REEPROV_INGEST_KEY,x-reeprov-project-id=$REEPROV_PROJECT_ID"

cat > agent.mjs <<'EOF'
import { trace } from "@opentelemetry/api";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

const provider = new NodeTracerProvider({ spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())] });
provider.register();
const tracer = trace.getTracer("my-agent");

// reeprov.execution.complete on the root span ends the run.
const agent = { "gen_ai.operation.name": "invoke_agent", "reeprov.execution.complete": true };
const tool = { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "lookup_account" };
tracer.startActiveSpan("invoke_agent", { attributes: agent }, (span) => {
  tracer.startSpan("lookup_account", { attributes: tool }).end();
  span.end();
});
await provider.shutdown();
EOF
node agent.mjs
# A received trace is observation. It is not recorded replay.`,

  langgraph: adapterExample("LangGraph", "examples/connect/langgraph-agent", "reeprov_langgraph.py"),
  "openai-agents": adapterExample("OpenAI Agents", "examples/connect/openai-agents-sdk", "reeprov_openai_agents.py"),

  "offline-import": `# Replace this sample with your own export.
cat > execution.json <<JSON
{
  "run_id": "import-$(date +%s)",
  "workflow_id": "main",
  "events": [{
    "event_id": "tool-1",
    "run_id": "sample",
    "workflow_id": "main",
    "timestamp": "2026-01-01T00:00:00Z",
    "event_type": "tool_call_completed",
    "status": "completed",
    "metadata": { "tool_name": "lookup_account" }
  }]
}
JSON

curl -sS --fail-with-body -X POST "$REEPROV_URL/api/ingest/import" \\
  -H "content-type: application/json" -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -H "x-reeprov-project-id: $REEPROV_PROJECT_ID" --data-binary @execution.json`,
};

/**
 * A shell script to paste into an empty directory. The connectivity
 * qualification runs exactly this text for every method.
 */
export function buildSetupSnippet(input: SetupSnippetInput): string {
  const methodId = input.methodId ?? languageToMethodId(input.language);
  const install = connectMethodById(methodId)?.install ?? "";
  return [
    ...(/^(npm|pip) /.test(install) ? [install] : []),
    buildEnvBlock(input),
    SCRIPTS[methodId] ?? SCRIPTS["rest"],
  ].join("\n\n");
}
