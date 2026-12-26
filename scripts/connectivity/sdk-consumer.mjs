/** Uses the installed @reeprov/client as an external project would. Prints one JSON line. */
import process from "node:process";
import console from "node:console";
import { ReeprovClient, ReeprovError } from "@reeprov/client";

const [mode, runId] = process.argv.slice(2);
const event = (fields) => ({
  event_id: `${runId}:same`, run_id: runId, workflow_id: "main", timestamp: "2026-01-01T00:00:00Z",
  event_type: "node_completed", status: "completed", ...fields,
});
/** What the caller of an SDK method learns: a returned acknowledgement or a thrown error. */
const outcome = (call) => call.then(
  (ack) => ({ ack: ack ?? null }),
  (error) => ({ error: { name: error.name, status: error.status ?? error.statusCode ?? null, known: error instanceof ReeprovError } }),
);
const tool = (client, name, fields) => outcome(client.toolCallCompleted({ run_id: runId, tool_name: name, arguments: { name }, ...fields }));

const report = {};
if (mode === "contract") {
  const client = new ReeprovClient({ failOpen: false });
  await client.startRun({ run_id: runId, summary: "SDK contract" });
  report.first = await outcome(client.emitTraceEvent(event({ node_id: "original" })));
  report.duplicate = await outcome(client.emitTraceEvent(event({ node_id: "original" })));
  report.conflict = await outcome(client.emitTraceEvent(event({ node_id: "changed" })));
  report.model = await outcome(client.modelCallCompleted({ run_id: runId, model: "scripted", provider: "local", prompt: "p", response: "r", input_tokens: 3, output_tokens: 2 }));
  report.tool = await tool(client, "lookup_account", { output: { active: true } });
  report.failedTool = await tool(client, "page_on_call", { error: "pager unavailable" });
  await client.completeRun({ run_id: runId, summary: "done" });
} else if (mode === "error") {
  report.failClosed = await outcome(new ReeprovClient({ failOpen: false }).startRun({ run_id: runId, summary: "refused" }));
  report.failOpen = await outcome(new ReeprovClient({ failOpen: true }).startRun({ run_id: runId, summary: "refused" }));
} else if (mode === "checkpoint") {
  const client = new ReeprovClient({ failOpen: false });
  await client.startRun({ run_id: runId, summary: "Checkpoint and handoff" });
  report.handoff = await outcome(client.recordHandoff({ run_id: runId, from_agent_id: "triage", to_agent_id: "billing" }));
  report.checkpoint = await outcome(client.registerCheckpoint({ run_id: runId, checkpoint_id: "after_triage", state: { route: "billing" }, step_id: "triage", resume_step_index: 1, adapter: { adapter_id: "consumer", adapter_version: "1" } }));
  await client.completeRun({ run_id: runId, summary: "done" });
}
console.log(JSON.stringify(report));
