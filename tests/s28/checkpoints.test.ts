/** Checkpoint qualification: every state from observation to a resumed execution, on files and PostgreSQL. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { registerCheckpoint } from "@/lib/core/capture/checkpointRegistration";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import { describeHostAdapter, runHostFork, runHostReplay } from "@/lib/core/external/hostRunner";
import { validateUploadedFork } from "@/lib/core/external/uploadValidation";
import { assessCheckpoint, verifiedResumesFrom } from "@/lib/core/fork/restorability";
import { getChildren } from "@/lib/core/fork/lineage";
import { getRunStore } from "@/lib/db/getStores";
import { ReeprovClient, canonicalSha256, createCapturingDependencies } from "@/packages/client-typescript/src/index";
import { PG_URL, stopPostgres, usePostgres } from "../s26/helpers";
import { startInProcessReeprov, INGEST_KEY, type InProcessReeprov } from "../s13/inProcessReeprov";
import { BASELINE, LIVE, corpusHost } from "./corpusHost";

const host = corpusHost(BASELINE);
let counter = 0;

/** A finished run whose checkpoint state is as large as asked. */
async function record(padding = 0) {
  const client = new ReeprovClient({ url: "http://reeprov.test", ingestKey: INGEST_KEY, projectId: "checkpoints", workflowId: "w", failOpen: false });
  const { run_id } = await client.startRun({ summary: "checkpoints", run_id: `run_cp_${Date.now()}_${counter++}` });
  await client.checkpointObserved({ run_id, checkpoint_id: "seen", step_id: "plan" });
  const state = { results: {}, ...(padding ? { padding: "x".repeat(padding) } : {}) };
  const register = (checkpoint_id: string, index: number, after: Record<string, unknown>) => client.registerCheckpoint({
    run_id, checkpoint_id, step_id: host.steps[Math.max(index - 1, 0)]!, step_index: Math.max(index - 1, 0),
    position: index === 0 ? "BEFORE_STEP" : "AFTER_STEP", resume_step_index: index, state: after, adapter: host.identity,
  });
  await register("start", 0, state);
  const { output } = await host.run({
    state, fromStepIndex: 0, deps: createCapturingDependencies(client, run_id, LIVE),
    hooks: { onStepComplete: async (i, id, after) => { if (id === "fetch") await register("after_fetch", i + 1, after); } },
  });
  await client.completeRun({ run_id, summary: "done", output });
  return { client, run: (await getCanonicalRun(run_id))! };
}

const checkpoint = (run: RunArtifact, id: string) => run.checkpoints.find((c) => c.checkpoint_id === id)!;
/** Damages the evidence of one checkpoint. */
function damaged(run: RunArtifact, edit: (copy: RunArtifact, cp: RunArtifact["checkpoints"][number]) => void) {
  const copy = structuredClone(run);
  edit(copy, checkpoint(copy, "after_fetch"));
  return copy;
}

const backends = [["files", false], ["PostgreSQL", true]] as const;
describe.each(backends)("checkpoints on %s", (_name, postgres) => {
  const only = postgres && !PG_URL ? it.skip : it;
  let srv: InProcessReeprov;
  beforeEach(async () => {
    if (postgres && !PG_URL) return;
    srv = await startInProcessReeprov();
    if (postgres) await usePostgres();
  });
  afterEach(async () => {
    if (postgres && !PG_URL) return;
    await srv.restore();
    if (postgres) await stopPostgres();
  });

  only("moves from observed to registered to restored, each on its own evidence", async () => {
    const { run } = await record();
    expect(run.checkpoint_observations?.map((o) => o.checkpoint_id)).toEqual(["seen"]);
    expect(run.checkpoints.map((c) => c.checkpoint_id)).toEqual(["start", "after_fetch"]);
    expect(assessCheckpoint(run, checkpoint(run, "after_fetch"))).toMatchObject({ status: "STATE_VALID_HOST_UNVERIFIED", advertised_restorable: false });

    const fork = await runHostFork({ source: run, adapter: host, checkpointId: "after_fetch", mutations: [] });
    expect(fork.status, fork.errors.join()).toBe("COMPLETED");
    expect(fork.resume_proof).toMatchObject({ first_executed_step_index: 2, prefix_steps_executed: 0 });
    expect(validateUploadedFork(run, fork.child_artifact!)).toMatchObject({ ok: true });
    await saveCanonicalRun(fork.child_artifact!);
    const verifiedResumes = verifiedResumesFrom(await getChildren(run.identity.run_id));
    expect(assessCheckpoint(run, checkpoint(run, "after_fetch"), { verifiedResumes })).toMatchObject({ status: "RESTORABLE", advertised_restorable: true });
    expect(assessCheckpoint(run, checkpoint(run, "start"), { verifiedResumes }).advertised_restorable).toBe(false);
  });

  only("restores a state far above the inline limit", async () => {
    const { run } = await record(300_000);
    const replay = await runHostReplay({ source: run, adapter: host, checkpointId: "after_fetch" });
    expect([replay.status, replay.verification]).toEqual(["MATCHED", "VERIFIED"]);
  });

  only("refuses damaged, foreign and incompatible checkpoints", async () => {
    const { run } = await record();
    const refused: Record<string, RunArtifact> = {
      "changed state": damaged(run, (copy, cp) => { copy.state.find((s) => s.snapshot_id === cp.state_snapshot_id)!.state_data = { results: { forged: true } }; }),
      "changed fingerprint": damaged(run, (_copy, cp) => { cp.state_hash = `sha256:${"0".repeat(64)}`; }),
      "missing snapshot": damaged(run, (copy, cp) => { copy.state = copy.state.filter((s) => s.snapshot_id !== cp.state_snapshot_id); }),
      "cursor beyond the recording": damaged(run, (_copy, cp) => { cp.boundary_cursor = 99; }),
    };
    for (const [what, copy] of Object.entries(refused)) {
      expect(assessCheckpoint(copy, checkpoint(copy, "after_fetch")).status, what).toBe("INVALID");
      expect((await runHostReplay({ source: copy, adapter: host, checkpointId: "after_fetch" })).status, what).toBe("UNSUPPORTED");
      expect((await runHostFork({ source: copy, adapter: host, checkpointId: "after_fetch", mutations: [] })).status, what).toBe("UNSUPPORTED");
    }
    const newer = corpusHost({ ...BASELINE, version: "2.0.0" });
    const replay = await runHostReplay({ source: run, adapter: newer, checkpointId: "after_fetch" });
    expect(replay.status).toBe("UNSUPPORTED");
    expect(replay.limitations.join()).toContain("INCOMPATIBLE_HOST_ADAPTER");
    const cannotResume = { ...host, supportsResume: () => false };
    expect((await runHostReplay({ source: run, adapter: cannotResume, checkpointId: "after_fetch" })).limitations.join()).toContain("UNSUPPORTED_RESUME_POINT");
    // An observation is no checkpoint.
    expect((await runHostReplay({ source: run, adapter: host, checkpointId: "seen" })).status).toBe("UNSUPPORTED");
  });

  only("refuses a fork with the lineage of another run", async () => {
    const [{ run }, { run: other }] = [await record(), await record()];
    const { child_artifact: child } = await runHostFork({ source: run, adapter: host, checkpointId: "after_fetch", mutations: [] });
    expect(validateUploadedFork(other, child!)).toMatchObject({ ok: false });
    const invented = structuredClone(child!);
    invented.boundaries[0]!.output!.content = { id: "T-forged" };
    invented.boundaries[0]!.output!.hash = await canonicalSha256({ id: "T-forged" });
    if (invented.boundaries[0]!.content_hashes) invented.boundaries[0]!.content_hashes.output_hash = invented.boundaries[0]!.output!.hash;
    const result = validateUploadedFork(run, invented);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain("REUSED_CALL_NOT_RECORDED");
  });

  only("rejects a state that changed on the way, and state it may not keep", async () => {
    const { client, run } = await record();
    const { run_id } = await client.startRun({ summary: "running", run_id: `${run.identity.run_id}_running` });
    const legacy = (await getRunStore().getRun(run_id))!;
    const input = { step_id: "plan", resume_step_index: 0, boundary_cursor: 0, state: { a: 1 }, adapter: host.identity };
    expect(await registerCheckpoint(run_id, { ...input, checkpoint_id: "bad", state_hash: `sha256:${"1".repeat(64)}` }, legacy)).toMatchObject({ code: "CHECKPOINT_STATE_HASH_MISMATCH" });
    expect(await registerCheckpoint(run_id, { ...input, checkpoint_id: "ahead", boundary_cursor: 3 }, legacy)).toMatchObject({ code: "CURSOR_AHEAD_OF_EVIDENCE" });
    expect(await registerCheckpoint(run_id, { ...input, checkpoint_id: "secret", state: { api_key: `sk-${"a1B2".repeat(8)}` } }, legacy))
      .toMatchObject({ status: "REGISTERED_NOT_RESTORABLE" });
  });
});

describe("host contract", () => {
  it("describes a host and names what is wrong with it", () => {
    expect(describeHostAdapter(host)).toMatchObject({ compatible: true, contract_version: "1.0", steps: expect.arrayContaining([{ index: 2, id: "decide", resumable: true }]) });
    expect(describeHostAdapter({ ...host, contractVersion: "2.0" }).errors.join()).toContain("UNSUPPORTED_HOST_CONTRACT");
    expect(describeHostAdapter({ steps: [] } as never).errors).toHaveLength(5);
  });
});
