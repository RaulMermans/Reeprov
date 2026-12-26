/** Side-effect safety of replay and fork, with tools that count what they really do. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { runHostFork, runHostReplay } from "@/lib/core/external/hostRunner";
import { replayClaimErrors } from "@/lib/core/external/uploadValidation";
import { ReplayRuntime } from "@/lib/core/replay/runtime";
import { HostCallError, ReeprovClient, createCapturingDependencies, type HostDependencies, type ReeprovHostAdapter } from "@/packages/client-typescript/src/index";
import { startInProcessReeprov, INGEST_KEY, type InProcessReeprov } from "../s13/inProcessReeprov";

let srv: InProcessReeprov;
let executed: string[];
beforeEach(async () => { srv = await startInProcessReeprov(); executed = []; });
afterEach(() => srv.restore());

const read = (deps: HostDependencies) => deps.callTool({ name: "read_balance", args: { id: 1 }, sideEffect: "read_only" });
const pay = (deps: HostDependencies, amount = 10) => deps.callTool({ name: "pay", args: { amount }, sideEffect: "external_side_effect" });

/** Counts every live execution. `pay` answers, refuses above 100, and never answers for 13. */
const live = {
  callModel: async () => "ok",
  async callTool({ name, args }: { name: string; args: unknown }) {
    executed.push(name);
    const { amount } = args as { amount?: number };
    if (amount === 13) throw Object.assign(new Error("No answer."), { code: "NO_ANSWER", outcomeUnknown: true });
    if (amount !== undefined && amount > 100) throw Object.assign(new Error("Limit exceeded."), { code: "LIMIT" });
    return { name, amount };
  },
};

type Body = (deps: HostDependencies, state: Record<string, unknown>) => Promise<unknown>;
const hostOf = (body: Body): ReeprovHostAdapter => ({
  identity: { adapter_id: "test.side-effects", adapter_version: "1" },
  steps: ["only"],
  initialState: () => ({ id: 1, amount: 10 }),
  supportsResume: () => true,
  async run({ state, deps, hooks }) {
    await hooks?.onStepStart?.(0, "only");
    const output = await body(deps, state);
    await hooks?.onStepComplete?.(0, "only", state);
    return { state, output };
  },
});

async function record(body: Body) {
  const host = hostOf(body);
  const client = new ReeprovClient({ url: "http://reeprov.test", ingestKey: INGEST_KEY, projectId: "effects", workflowId: "w", failOpen: false });
  const { run_id } = await client.startRun({ summary: "effects" });
  await client.registerCheckpoint({ run_id, checkpoint_id: "start", position: "BEFORE_STEP", step_id: "only", step_index: 0, resume_step_index: 0, state: host.initialState({}), adapter: host.identity });
  const { output } = await host.run({ state: host.initialState({}), fromStepIndex: 0, deps: createCapturingDependencies(client, run_id, live) });
  await client.completeRun({ run_id, summary: "done", output });
  const run = (await getCanonicalRun(run_id))!;
  executed = [];
  return { host, run };
}
const caught = (call: Promise<unknown>) => call.catch((e: HostCallError) => ({ name: e.name, code: e.code, message: e.message }));

it("answers reads, writes, duplicates, refusals and lost answers from the recording", async () => {
  const { host, run } = await record(async (deps) => [
    await read(deps), await pay(deps), await pay(deps), await caught(pay(deps, 500)), await caught(pay(deps, 13)),
  ]);
  expect(run.boundaries.map((b) => b.status)).toEqual(["completed", "completed", "completed", "failed", "interrupted"]);
  const replay = await runHostReplay({ source: run, adapter: host });
  expect([replay.status, replay.verification, replay.output_check?.status]).toEqual(["MATCHED", "VERIFIED", "MATCHED"]);
  expect(replay.final_output).toMatchObject({ 3: { name: "HostCallError", code: "LIMIT" }, 4: { code: "NO_ANSWER" } });
  expect(replay.boundary_matches?.filter((m) => m.side_effect_substituted)).toHaveLength(4);
  expect(replay.limitations.join()).toContain("'pay' took effect outside the agent is unknown");
  expect(executed).toEqual([]);
});

it("refuses a write that the recording does not have", async () => {
  const { run } = await record(async (deps) => pay(deps));
  const replay = await runHostReplay({ source: run, adapter: hostOf(async (deps) => [await pay(deps), await caught(pay(deps, 11))]) });
  expect(replay.status).toBe("DIVERGED");
  expect(replay.divergences[0]?.divergence_type).toBe("EXTRA_BOUNDARY");
  expect(executed).toEqual([]);
});

it("reports a network attempt that the host hides", async () => {
  const { run } = await record(async (deps) => pay(deps));
  const replay = await runHostReplay({
    source: run,
    adapter: hostOf(async (deps) => { await fetch("http://127.0.0.1:9/").catch(() => undefined); return pay(deps); }),
  });
  expect([replay.status, replay.verification]).toEqual(["BLOCKED", "UNVERIFIED"]);
  expect(replay.divergences[0]?.divergence_type).toBe("NETWORK_ATTEMPT_BLOCKED");
});

it("treats a redacted response as partial at best", async () => {
  const secret = `sk-${"a1B2".repeat(8)}`;
  const body: Body = async (deps) => { await deps.callModel({ provider: "p", model: "m" }); return "done"; };
  const original = live.callModel;
  live.callModel = async () => `use ${secret}`;
  const { host, run } = await record(body).finally(() => { live.callModel = original; });
  const exact = await runHostReplay({ source: run, adapter: host });
  expect([exact.status, exact.divergences[0]?.divergence_type]).toEqual(["UNSUPPORTED", "OUTPUT_UNVERIFIABLE"]);
  const partial = await runHostReplay({ source: run, adapter: host, verification: "ALLOW_PARTIAL" });
  expect([partial.status, partial.verification]).toEqual(["MATCHED", "PARTIALLY_VERIFIED"]);
});

it("never executes or invents a call in a fork", async () => {
  const { host, run } = await record(async (deps, state) => {
    const balance = await caught(deps.callTool({ name: "read_balance", args: { id: state.id }, sideEffect: "read_only" }));
    return [balance, await caught(pay(deps, state.amount as number))];
  });
  const patch = (key: string, value: unknown) => [{ mutation_id: key, mutation_type: "state_patch" as const, target_identifier: `/${key}`, description: key, mutated_value: value }];
  const changedWrite = await runHostFork({ source: run, adapter: host, checkpointId: "start", mutations: patch("amount", 20) });
  expect(changedWrite.call_dispositions.map((d) => d.disposition)).toEqual(["RECORDED_REUSED", "BLOCKED_SIMULATED"]);
  // The host catches the refusal. The fork has failed all the same.
  const changedRead = await runHostFork({ source: run, adapter: host, checkpointId: "start", mutations: patch("id", 2) });
  expect(changedRead.status).toBe("FAILED");
  expect(changedRead.errors.join()).toContain("offline forks never execute live tools");
  const unknownTarget = await runHostFork({ source: run, adapter: host, checkpointId: "start", mutations: patch("nowhere", 1) });
  expect([unknownTarget.status, unknownTarget.errors.join()]).toEqual(["FAILED", expect.stringContaining("MUTATION_TARGET_NOT_FOUND")]);
  // An overridden call still uses up its recorded twin, so the next call is reused.
  const overridden = await runHostFork({
    source: run, adapter: host, checkpointId: "start",
    mutations: [{ mutation_id: "o", mutation_type: "tool_result_override", target_identifier: "read_balance", description: "o", mutated_value: { balance: 0 } }],
  });
  expect(overridden.call_dispositions.map((d) => d.disposition)).toEqual(["OVERRIDDEN", "RECORDED_REUSED"]);
  expect(executed).toEqual([]);
});

it("checks a recording without a host, and says that no host step ran", async () => {
  const { run } = await record(async (deps) => [await read(deps), await caught(pay(deps, 500))]);
  const result = await new ReplayRuntime(run).replay(run);
  expect(result.status).toBe("MATCHED");
  expect(result.host_execution?.kind).toBe("RECORDED_SELF_CHECK");
  expect([result.boundaries_substituted, result.steps_executed]).toEqual([2, 0]);
});

it("does not match a run that was interrupted after its last call", async () => {
  const { host, run } = await record(async (deps) => pay(deps));
  const finished = await runHostReplay({ source: run, adapter: host });
  expect([finished.status, replayClaimErrors(finished, run)]).toEqual(["MATCHED", []]);
  const interrupted = structuredClone(run);
  interrupted.execution.status = "running";
  const replay = await runHostReplay({ source: interrupted, adapter: host });
  expect([replay.status, replay.verification, replay.divergences[0]?.divergence_type]).toEqual(["UNSUPPORTED", "UNVERIFIED", "RECORDING_INCOMPLETE"]);
  expect(replayClaimErrors(replay, interrupted)).toEqual([]);
  expect(replayClaimErrors(finished, interrupted).join()).toContain("RECORDING_INCOMPLETE");
});
