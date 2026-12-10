import { connectMethodById } from "./connectMethods";
import type { ProjectLanguage } from "@/lib/projects/projectTypes";

export interface SetupSnippetInput {
  language: ProjectLanguage;
  projectId: string;
  projectName: string;
  endpoint: string;
  ingestKey: string;
  demoMode?: boolean;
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
    `export REEPROV_PROJECT_ID="${input.projectId}"`,
    `export REEPROV_INGEST_KEY="${key}"`,
    `export REEPROV_WORKFLOW_ID="main"`,
  ].join("\n");
}

export function buildSetupSnippet(input: SetupSnippetInput): string {
  const method = connectMethodById(languageToMethodId(input.language));
  const env = buildEnvBlock(input);
  const pid = input.projectId || "my-agent-project";
  const name = input.projectName || pid;
  const install = method?.install ?? "";

  if (input.language === "typescript") {
    return `# Install (actual package name):
${install}

# Shell / .env configuration:
${env}

# Application code:
import { ReeprovClient } from "@reeprov/client";

const reeprov = new ReeprovClient({
  url: process.env["REEPROV_URL"],
  ingestKey: process.env["REEPROV_INGEST_KEY"],
  projectId: "${pid}",
  projectName: "${name}",
  workflowId: "main",
});

const issues = reeprov.validateConfiguration();
if (issues.length) console.warn(issues);

const run = await reeprov.startRun({ summary: "Processing agent task" });
try {
  await reeprov.toolCallCompleted({
    run_id: run.run_id,
    tool_name: "local_account_lookup",
    arguments: { account: "synthetic-account" },
    output: { active: true },
    permission_class: "read_only",
  });
  await reeprov.completeRun({ run_id: run.run_id, summary: "Task completed successfully" });
} catch (err) {
  await reeprov.failRun({ run_id: run.run_id, error_summary: String(err) });
}`;
  }

  if (input.language === "python") {
    return `# Install from this repository (PyPI is not published):
${install}

# Shell / .env configuration:
${env}

from reeprov_client import ReeprovClient
import os

reeprov = ReeprovClient(
    url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
    ingest_key=os.environ["REEPROV_INGEST_KEY"],
    project_id="${pid}",
    project_name="${name}",
    workflow_id="main",
)
for issue in reeprov.validate_configuration():
    print(issue)

run_id = reeprov.start_run(summary="Processing synthetic agent task")
reeprov.tool_call_completed(
    run_id=run_id,
    tool_name="local_account_lookup",
    arguments={"account": "synthetic-account"},
    output={"active": True},
    permission_class="read_only",
)
reeprov.complete_run(run_id=run_id, summary="Task completed successfully")`;
  }

  return `# Language-independent REST (no SDK).
${env}

RUN_ID="${pid}-$(date +%s)"

curl -s -X POST "$REEPROV_URL/api/runs/start" \\
  -H "Content-Type: application/json" \\
  -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -d "{
    \\"run_id\\": \\"$RUN_ID\\",
    \\"project_id\\": \\"$REEPROV_PROJECT_ID\\",
    \\"project_name\\": \\"${name}\\",
    \\"workflow_id\\": \\"main\\",
    \\"summary\\": \\"First instrumented run\\"
  }"

curl -s -X POST "$REEPROV_URL/api/traces/boundaries" \\
  -H "Content-Type: application/json" \\
  -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -d "{
    \\"boundaries\\": [{
      \\"runId\\": \\"$RUN_ID\\",
      \\"boundaryType\\": \\"tool_call\\",
      \\"name\\": \\"local_account_lookup\\",
      \\"input\\": {\\"account\\": \\"synthetic-account\\"},
      \\"output\\": {\\"active\\": true},
      \\"declaredSideEffectClass\\": \\"read_only\\"
    }]
  }"

curl -s -X POST "$REEPROV_URL/api/runs/complete" \\
  -H "Content-Type: application/json" \\
  -H "x-reeprov-key: $REEPROV_INGEST_KEY" \\
  -d "{\\"run_id\\": \\"$RUN_ID\\", \\"summary\\": \\"Completed successfully\\"}"`;
}
