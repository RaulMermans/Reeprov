/**
 * Minimal custom TypeScript agent with @reeprov/client. No paid model.
 *
 *     npm install @reeprov/client
 *     node --experimental-strip-types agent.ts [--fail]
 */
import { ReeprovClient } from "@reeprov/client";

const AGENT = { agent_id: "connect-typescript-agent" };

function mockModel(ticket: string): { decision: string; reason: string } {
  if (ticket.toLowerCase().includes("outage")) {
    return { decision: "escalate", reason: "service outage keyword" };
  }
  return { decision: "resolve", reason: "standard request" };
}

function lookupAccount(account: string): { active: boolean } {
  return { active: account !== "missing" };
}

export async function run(fail: boolean): Promise<string> {
  const client = new ReeprovClient({
    url: process.env["REEPROV_URL"] ?? "http://127.0.0.1:3000",
    ingestKey: process.env["REEPROV_INGEST_KEY"],
    projectId: process.env["REEPROV_PROJECT_ID"] ?? "connect-typescript-agent",
    workflowId: "main",
    failOpen: false,
  });

  const ticket = fail ? "P0 outage on payments" : "Reset password for acct-1";
  const started = await client.startRun({ summary: ticket });
  try {
    const account = lookupAccount(fail ? "missing" : "acct-1");
    await client.toolCallCompleted({
      run_id: started.run_id,
      tool_name: "lookup_account",
      arguments: { account: fail ? "missing" : "acct-1" },
      output: account,
      ...(account.active ? {} : { error: "no such account" }),
      permission_class: "read_only",
      metadata: AGENT,
    });
    const decision = mockModel(ticket);
    await client.modelCallCompleted({
      run_id: started.run_id,
      model: "mock-classifier",
      provider: "local-mock",
      prompt: ticket,
      response: decision,
      metadata: AGENT,
    });
    if (fail || !account.active) {
      throw new Error("account lookup failed");
    }
    await client.completeRun({ run_id: started.run_id, summary: "Resolved locally" });
  } catch (error) {
    await client.failRun({ run_id: started.run_id, error_summary: String(error) });
    throw error;
  }
  return started.run_id;
}

const fail = process.argv.includes("--fail");
const runId = await run(fail);
console.log(runId);
