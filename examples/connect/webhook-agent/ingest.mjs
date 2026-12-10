#!/usr/bin/env node
const url = process.env.REEPROV_URL ?? "http://127.0.0.1:3000";
const key = process.env.REEPROV_INGEST_KEY;
const project = process.env.REEPROV_PROJECT_ID ?? "webhook-agent";
if (!key) process.exit(1);
const runId = `webhook-${Date.now()}`;
const headers = { "content-type": "application/json", "x-reeprov-key": key };
async function post(path, body) {
  const res = await fetch(`${url.replace(/\/$/, "")}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
  return res.json();
}
await post("/api/runs/start", {
  run_id: runId, project_id: project, project_name: "Webhook agent", workflow_id: "main", summary: "Webhook start",
});
await post("/api/traces/events", {
  events: [{
    event_id: `${runId}::tool`, run_id: runId, workflow_id: "main",
    timestamp: new Date().toISOString(), event_type: "tool_call_completed", status: "completed",
  }],
});
await post("/api/runs/complete", { run_id: runId, summary: "Webhook complete" });
console.log(runId);
