/**
 * Writes the store in this directory. It was run once, with the code of commit
 * f81b68e (the end of Sprint 28), so that later versions are tested against
 * what that release really stored. Running it with newer code defeats its
 * purpose: check out f81b68e first.
 *
 *   npx tsx tests/fixtures/s28-store/generate.ts <output directory>
 *
 * With DATABASE_URL set, the same records also go to that empty database,
 * from which postgres.sql was taken: pg_dump --no-owner --inserts.
 * All data is synthetic.
 */
import { rename } from "node:fs/promises";
import { POST as createProject } from "@/app/api/projects/route";
import { POST as createSuite } from "@/app/api/evals/suites/route";
import { POST as evaluate } from "@/app/api/evals/runs/route";
import { POST as createBaseline } from "@/app/api/baselines/route";
import { POST as gate } from "@/app/api/regressions/gate/route";
import { POST as uploadReplay } from "@/app/api/runs/[runId]/replays/route";
import { POST as uploadFork } from "@/app/api/runs/[runId]/forks/route";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { inlinePayloads } from "@/lib/core/capture/payloads";
import { runHostFork, runHostReplay } from "@/lib/core/external/hostRunner";
import { closeDb } from "@/lib/db/client";
import { ReeprovClient, createCapturingDependencies } from "@/packages/client-typescript/src/index";
import { ACCESS_KEY, post, suite } from "../../s26/helpers";
import { startInProcessReeprov, INGEST_KEY } from "../../s13/inProcessReeprov";
import { BASELINE, LIVE, corpusHost } from "../../s28/corpusHost";

const host = corpusHost(BASELINE);
const databaseUrl = process.env["DATABASE_URL"];
const srv = await startInProcessReeprov();
if (databaseUrl) process.env["DATABASE_URL"] = databaseUrl;
process.env["REEPROV_ACCESS_KEY"] = ACCESS_KEY;
process.env["REEPROV_MODE"] = "self_hosted";

async function must(response: Promise<Response>): Promise<Record<string, unknown>> {
  const res = await response;
  const body = await res.json() as Record<string, unknown>;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(body)}`);
  return body;
}

const client = (projectId: string) => new ReeprovClient({ url: "http://reeprov.test", ingestKey: INGEST_KEY, projectId, workflowId: "transfer", failOpen: false });

/** A run with events, a stored payload above the inline limit, two checkpoints and an outcome. */
async function record(runId: string, projectId: string, finish = true): Promise<void> {
  const c = client(projectId);
  await c.startRun({ summary: "Synthetic transfer", run_id: runId });
  await c.emitTraceEvent({ run_id: runId, workflow_id: "transfer", event_id: `${runId}::note`, event_type: "node_completed", status: "completed", node_id: "plan", timestamp: new Date().toISOString() });
  const state = { results: {}, padding: "x".repeat(6000) };
  const register = (checkpoint_id: string, index: number, after: Record<string, unknown>) => c.registerCheckpoint({
    run_id: runId, checkpoint_id, step_id: host.steps[Math.max(index - 1, 0)]!, step_index: Math.max(index - 1, 0),
    position: index === 0 ? "BEFORE_STEP" : "AFTER_STEP", resume_step_index: index, state: after, adapter: host.identity,
  });
  await register("start", 0, state);
  const live = {
    ...LIVE,
    callTool: async (call: { name: string; args: unknown }) =>
      call.name === "get_account" ? { balance: 120, owner: "synthetic", history: "h".repeat(9000) } : LIVE.callTool(call),
  };
  const { output } = await host.run({
    state, fromStepIndex: 0, deps: createCapturingDependencies(c, runId, live),
    hooks: { onStepComplete: async (i, id, after) => { if (id === "fetch") await register("after_fetch", i + 1, after); } },
  });
  if (finish) await c.completeRun({ run_id: runId, summary: "done", output: { ...(output as object), severity: "high" } });
}

for (const id of ["s28-project", "s28-other"]) await must(createProject(post("/api/projects", { id, name: id })));
await record("run_s28_complete", "s28-project");
await record("run_s28_died", "s28-project", false);
await record("Run_S28_MixedCase", "s28-project");
await record("run_s28_other", "s28-other");

const source = await inlinePayloads((await getCanonicalRun("run_s28_complete"))!);
const params = { params: Promise.resolve({ runId: "run_s28_complete" }) };
const replay = await runHostReplay({ source, adapter: host });
await must(uploadReplay(post("/r", { replay }), params));
const fork = await runHostFork({ source, adapter: host, checkpointId: "after_fetch", mutations: [] });
await must(uploadFork(post("/f", { child_artifact: await inlinePayloads(fork.child_artifact!) }), params));

const s = suite("s28-suite");
await must(createSuite(post("/s", s)));
await must(evaluate(post("/e", { run_id: "run_s28_complete", suite_id: s.suite_id, suite_version: 1 })));
const { baseline } = await must(createBaseline(post("/b", { project_id: "s28-project", run_id: "run_s28_complete", eval_suite_id: s.suite_id, approved_by: "fixture" }))) as { baseline: { baseline_id: string } };
await must(gate(post("/g", { baseline_id: baseline.baseline_id, candidate_run_id: "run_s28_complete" })));

await new Promise((resolve) => setTimeout(resolve, 200));
if (databaseUrl) await closeDb();
await rename(srv.storeDir, process.argv[2]!);
console.log("written");
