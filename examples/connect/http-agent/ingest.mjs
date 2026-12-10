#!/usr/bin/env node
/* global fetch */
/** Language-independent REST ingest. No native SDK. */

const url = (process.env.REEPROV_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const key = process.env.REEPROV_INGEST_KEY;
const projectId = process.env.REEPROV_PROJECT_ID ?? "connect-http-agent";
const fail = process.argv.includes("--fail");

if (!key) {
  console.error("REEPROV_INGEST_KEY is required.");
  process.exit(1);
}

async function post(path, body) {
  const response = await fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-reeprov-key": key },
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${path} ${response.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

const runId = `${projectId}-${Date.now()}`;
const ticket = fail ? "P0 outage on payments" : "Reset password for acct-1";

await post("/api/runs/start", {
  run_id: runId,
  project_id: projectId,
  project_name: "Connect HTTP agent",
  workflow_id: "main",
  summary: ticket,
});

await post("/api/traces/boundaries", {
  boundaries: [
    {
      runId,
      boundaryType: "tool_call",
      name: "lookup_account",
      input: { account: fail ? "missing" : "acct-1" },
      output: { active: !fail },
      declaredSideEffectClass: "read_only",
    },
    {
      runId,
      boundaryType: "model_call",
      name: "mock-classifier",
      input: { prompt: ticket },
      output: { decision: fail ? "escalate" : "resolve" },
    },
  ],
});

if (fail) {
  await post("/api/runs/fail", { run_id: runId, error_summary: "account lookup failed" });
} else {
  await post("/api/runs/complete", { run_id: runId, summary: "Resolved locally" });
}

console.log(runId);
