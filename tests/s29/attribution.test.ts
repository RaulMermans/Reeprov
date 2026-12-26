/** Signed runner results: what is accepted, what is refused, and what a signature does not mean. On files and PostgreSQL. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getReplays } from "@/app/api/runs/[runId]/replays/route";
import { GET as getReliability } from "@/app/api/runs/[runId]/reliability/route";
import { credentialStillValid, revokeCredential } from "@/lib/auth/projectCredentials";
import { generateRunnerKey, keyFingerprint, publicKeyPem, readPrivateKey, readPublicKey, resultDigest, signEnvelope, verifyEnvelope } from "@/lib/core/attestation/envelope";
import { consumeChallenge, findRunnerKey, registerRunnerKey, revokeRunnerKey } from "@/lib/core/attestation/registry";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { getReplayResult, listReplaysForRun, saveReplayResult } from "@/lib/core/replay/persistence";
import { listRunnerKeys } from "@/lib/core/attestation/registry";
import { replayTrust } from "@/lib/core/trust/evidenceTrust";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import {
  answer, backends, challenge, context, credential, forkOf, newProject, OWNER, recordRun, replayOf, request, signFork, signReplay,
  startBackend, stopBackend, unavailable, uploadFork, uploadReplay, type TestProject,
} from "./helpers";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import type { ReplayResult } from "@/lib/core/replay/contracts";

describe("keys", () => {
  it("refuses a private key where a public one belongs, and keys of another kind", async () => {
    const { privateKeyPem, publicKeyPem: pem, keyId } = generateRunnerKey();
    expect(() => readPublicKey(privateKeyPem)).toThrow(/must stay on the runner/);
    expect(keyFingerprint(readPublicKey(pem))).toBe(keyId);
    expect(publicKeyPem(readPrivateKey(privateKeyPem))).toBe(pem);
    const { generateKeyPairSync } = await import("node:crypto");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => readPublicKey(rsa)).toThrow(/Ed25519/);
  });

  it("does not verify an envelope of which any field was changed", () => {
    const { privateKeyPem, publicKeyPem: pem } = generateRunnerKey();
    const signed = signEnvelope({
      result_type: "HOST_REPLAY", result_id: "r", project_id: "p", run_id: "u", experiment_id: null, adapter: null, host_contract_version: "1.0",
      baseline_fingerprint: "b", checkpoint_id: null, result_digest: "d", challenge: "c",
    }, readPrivateKey(privateKeyPem));
    expect(verifyEnvelope(signed, readPublicKey(pem))).toBe(true);
    for (const field of Object.keys(signed.envelope)) {
      expect(verifyEnvelope({ ...signed, envelope: { ...signed.envelope, [field]: "changed" } }, readPublicKey(pem)), field).toBe(false);
    }
  });
});

describe.each(backends)("signed results on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let project: TestProject;
  let run: RunArtifact;
  let runId: string;
  let replay: ReplayResult;

  beforeEach(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    project = await newProject();
    run = await recordRun(project);
    runId = run.identity.run_id;
    replay = await replayOf(run);
    expect(replay.verification).toBe("VERIFIED");
  });
  afterEach(async () => {
    if (!unavailable(postgres)) await stopBackend(server, postgres);
  });

  const stored = async () => (await listReplaysForRun(runId)).length;
  const refused = async (result: Awaited<ReturnType<typeof uploadReplay>>, code: string, status = 422) => {
    expect(result.body.errors?.join(" "), JSON.stringify(result.body)).toContain(code);
    expect(result.status).toBe(status);
    expect(await stored()).toBe(0);
  };

  only("stores a signed replay and names its runner, without calling the outcome checked", async () => {
    expect(await uploadReplay(runId, replay, await signReplay(project, run, replay))).toMatchObject({ status: 201, body: { status: "STORED", attribution: "SIGNED" } });
    const { body } = await answer(await getReplays(request(`/api/runs/${runId}/replays`, OWNER), context(runId)));
    expect((body as unknown as { trust: Record<string, unknown> }).trust[replay.replay_id]).toMatchObject({
      source: "RUNNER_REPORTED", consistency: "CONSISTENT_WITH_RECORDING", outcome_check: "NOT_CHECKED",
      attribution: { status: "SIGNED", runner_name: "project-runner", key_id: project.keyId },
    });
  });

  only("labels an owner's upload without a signature as unsigned, and ignores an attribution the client claims", async () => {
    const claimed = { ...replay, attribution: { status: "SIGNED", runner_name: "me" } };
    const result = await uploadReplay(runId, replay);
    expect(result).toMatchObject({ status: 201, body: { attribution: "UNSIGNED" } });
    expect((await getReplayResult(replay.replay_id))?.attribution).toMatchObject({ status: "UNSIGNED", submitted_by: { role: "OWNER" } });
    const other = await uploadReplay(runId, { ...claimed, replay_id: "replay_claimed" });
    expect([400, 201]).toContain(other.status);
    expect((await getReplayResult("replay_claimed"))?.attribution?.status ?? "UNSIGNED").toBe("UNSIGNED");
  });

  only("shows a result from before signing as unsigned and never signs it afterwards", async () => {
    await saveReplayResult(replay);
    expect(replayTrust((await getReplayResult(replay.replay_id))!, []).attribution).toMatchObject({ status: "UNSIGNED", note: expect.stringContaining("before") });
    const again = await uploadReplay(runId, replay, await signReplay(project, run, replay));
    expect(again).toMatchObject({ status: 409, body: { errors: [expect.stringContaining("RESULT_ATTRIBUTION_CONFLICT")] } });
    expect((await getReplayResult(replay.replay_id))?.attribution).toBeUndefined();
  });

  only("refuses a changed result", async () => {
    const signed = await signReplay(project, run, replay);
    await refused(await uploadReplay(runId, { ...replay, limitations: ["changed on the way"] }, signed), "RESULT_CONTENT_MISMATCH");
  });

  only("refuses a changed signature and an envelope changed after signing", async () => {
    const signed = await signReplay(project, run, replay);
    const bytes = Buffer.from(signed.signature, "base64");
    bytes[5]! ^= 1;
    await refused(await uploadReplay(runId, replay, { ...signed, signature: bytes.toString("base64") }), "SIGNATURE_INVALID");
    await refused(await uploadReplay(runId, replay, { ...signed, envelope: { ...signed.envelope, experiment_id: "other" } }), "SIGNATURE_INVALID");
  });

  only("refuses unknown, foreign and revoked keys", async () => {
    const stranger = { ...project, privateKey: generateRunnerKey().privateKeyPem };
    await refused(await uploadReplay(runId, replay, await signReplay(stranger, run, replay)), "SIGNING_KEY_UNKNOWN");
    const other = await newProject("other");
    await refused(await uploadReplay(runId, replay, await signReplay({ ...project, privateKey: other.privateKey }, run, replay)), "SIGNING_KEY_UNKNOWN");
    const signed = await signReplay(project, run, replay);
    await revokeRunnerKey(project.id, project.keyId, "COMPROMISED");
    await refused(await uploadReplay(runId, replay, signed), "SIGNING_KEY_REVOKED");
  });

  only("refuses a signature made for something else", async () => {
    const cases: Array<[string, Parameters<typeof signReplay>[3]]> = [
      ["PROJECT_MISMATCH", { project_id: "another" }],
      ["RUN_MISMATCH", { run_id: "another" }],
      ["CHECKPOINT_MISMATCH", { checkpoint_id: "after_fetch" }],
      ["BASELINE_MISMATCH", { baseline_fingerprint: "sha256:0" }],
      ["RESULT_ID_MISMATCH", { result_id: "another" }],
      ["RESULT_TYPE_MISMATCH", { result_type: "HOST_FORK" }],
      ["ADAPTER_MISMATCH", { adapter: { adapter_id: "another", adapter_version: "1" } }],
      ["HOST_CONTRACT_UNSUPPORTED", { host_contract_version: "2.0" }],
      ["EXPERIMENT_MISMATCH", { experiment_id: "no-such-experiment" }],
    ];
    for (const [code, change] of cases) await refused(await uploadReplay(runId, replay, await signReplay(project, run, replay, change)), code);
  });

  only("refuses an envelope version it does not know", async () => {
    const signed = await signReplay(project, run, replay);
    await refused(await uploadReplay(runId, replay, { ...signed, envelope: { ...signed.envelope, envelope_version: 2 } }), "ENVELOPE_VERSION_UNSUPPORTED");
  });

  only("refuses a result for a recording that changed since", async () => {
    const signed = await signReplay(project, run, replay);
    const changed = structuredClone(run);
    changed.boundaries[1]!.name = "get_other_account";
    changed.boundaries[1]!.side_effect_class = "external_side_effect";
    await saveCanonicalRun(changed);
    await refused(await uploadReplay(runId, replay, signed), "");
    const again = await replayOf(changed);
    await refused(await uploadReplay(runId, again, await signReplay(project, run, again)), "BASELINE_MISMATCH");
  });

  only("uses a challenge once, for one stored result, and not when the result was refused", async () => {
    const nonce = await challenge(runId);
    await refused(await uploadReplay(runId, { ...replay, limitations: ["x"] }, await signReplay(project, run, replay, { challenge: nonce })), "RESULT_CONTENT_MISMATCH");
    expect((await uploadReplay(runId, replay, await signReplay(project, run, replay, { challenge: nonce }))).status).toBe(201);
    const second = await replayOf(run);
    const replayed = await uploadReplay(runId, second, await signReplay(project, run, second, { challenge: nonce }));
    expect(replayed).toMatchObject({ status: 422, body: { errors: [expect.stringContaining("CHALLENGE")] } });
    const invented = await uploadReplay(runId, second, await signReplay(project, run, second, { challenge: "invented" }));
    expect(invented.status).toBe(422);
    expect(await stored()).toBe(1);
  });

  only("refuses a challenge of another run", async () => {
    const other = await recordRun(project);
    const nonce = await challenge(other.identity.run_id);
    await refused(await uploadReplay(runId, replay, await signReplay(project, run, replay, { challenge: nonce })), "CHALLENGE");
    expect(await consumeChallenge(nonce, project.id, other.identity.run_id, "probe")).toBeNull(); // still unused
  });

  only("answers a repeated upload as a duplicate, and refuses other content under the same id", async () => {
    const signed = await signReplay(project, run, replay);
    expect((await uploadReplay(runId, replay, signed)).status).toBe(201);
    expect(await uploadReplay(runId, replay, signed)).toMatchObject({ status: 200, body: { status: "DUPLICATE", attribution: "SIGNED" } });
    // The runner lost the answer and signed the same result again.
    expect((await uploadReplay(runId, replay, await signReplay(project, run, replay))).status).toBe(200);
    const forged = { ...replay, limitations: ["other"] };
    const conflict = await uploadReplay(runId, forged, await signReplay(project, run, forged as ReplayResult));
    expect(conflict).toMatchObject({ status: 409, body: { errors: [expect.stringContaining("RESULT_ID_CONFLICT")] } });
    expect((await getReplayResult(replay.replay_id))?.limitations).toEqual(replay.limitations);
  });

  only("keeps the stored result when the same id is uploaded to another run", async () => {
    expect((await uploadReplay(runId, replay)).status).toBe(201);
    const other = await recordRun(project);
    const moved = await replayOf(other);
    expect((await uploadReplay(other.identity.run_id, { ...moved, replay_id: replay.replay_id })).status).toBe(409);
    expect((await getReplayResult(replay.replay_id))?.source_run_id).toBe(runId);
  });

  only("still checks the claims of a correctly signed result", async () => {
    const lie = { ...replay, boundary_matches: replay.boundary_matches?.slice(1) } as ReplayResult;
    const result = await uploadReplay(runId, lie, await signReplay(project, run, lie));
    expect(result.status).toBe(422);
    expect(await stored()).toBe(0);
  });

  only("does not let a signed but false result become checked", async () => {
    // The signer controls its own machine, so it can report whatever is consistent with the recording.
    const child = await forkOf(run);
    const lie = structuredClone(child);
    lie.execution.summary = "Everything was fixed.";
    if (lie.evidence?.final_outcome) lie.evidence.final_outcome.verification_status = "PASS";
    expect((await uploadFork(runId, lie, await signFork(project, run, lie))).status).toBe(201);
    const { body } = await answer(await getReliability(request(`/api/runs/${runId}/reliability`, OWNER), context(runId)));
    expect((body as unknown as { forks: Array<{ trust: unknown }> }).forks[0]!.trust).toMatchObject({ attribution: { status: "SIGNED" }, outcome_check: "NOT_CHECKED" });
  });

  only("stores a signed fork with its attribution, and repeats are duplicates", async () => {
    const child = await forkOf(run);
    const signed = await signFork(project, run, child);
    expect(await uploadFork(runId, child, signed), "first").toMatchObject({ status: 201, body: { attribution: "SIGNED" } });
    expect(await uploadFork(runId, child, signed), "repeat").toMatchObject({ status: 200, body: { status: "DUPLICATE" } });
    expect((await getCanonicalRun(child.identity.run_id))?.provenance.attribution).toMatchObject({ status: "SIGNED", runner_name: "project-runner" });
    const other = structuredClone(child);
    other.execution.summary = "changed";
    expect((await uploadFork(runId, other)).status).toBe(409);
  });

  only("rotates a key: old results stay attributed, the old key signs nothing new", async () => {
    expect((await uploadReplay(runId, replay, await signReplay(project, run, replay))).status).toBe(201);
    const next = generateRunnerKey();
    await registerRunnerKey({ projectId: project.id, name: "second", publicKey: next.publicKeyPem, replaces: project.keyId });
    expect(await findRunnerKey(project.id, project.keyId)).toMatchObject({ revocation_reason: "ROTATED" });
    const second = await replayOf(run);
    expect((await uploadReplay(runId, second, await signReplay(project, run, second))).body.errors?.[0]).toContain("SIGNING_KEY_REVOKED");
    expect((await uploadReplay(runId, second, await signReplay({ ...project, privateKey: next.privateKeyPem }, run, second))).status).toBe(201);
    const keys = await listRunnerKeys(project.id);
    expect(replayTrust((await getReplayResult(replay.replay_id))!, keys).attribution).toMatchObject({ status: "SIGNED", key_revoked: { reason: "ROTATED" } });
  });

  only("notices a stored result that is no longer what was signed", async () => {
    expect((await uploadReplay(runId, replay, await signReplay(project, run, replay))).status).toBe(201);
    const saved = (await getReplayResult(replay.replay_id))!;
    expect(resultDigest((({ attribution: _a, ...rest }) => rest)(saved))).toBe(resultDigest(replay));
    await saveReplayResult({ ...saved, limitations: ["edited in the store"] });
    expect(replayTrust((await getReplayResult(replay.replay_id))!, await listRunnerKeys(project.id)).attribution.status).toBe("SIGNATURE_NO_LONGER_VALID");
  });

  only("requires a signature from a runner credential and accepts one", async () => {
    const runner = await credential(project.id, "runner");
    await refused(await uploadReplay(runId, replay, undefined, runner.key), "SIGNATURE_REQUIRED");
    const signed = await signReplay(project, run, replay, { challenge: await challenge(runId, runner.key) });
    expect((await uploadReplay(runId, replay, signed, runner.key)).status).toBe(201);
    expect((await getReplayResult(replay.replay_id))?.attribution).toMatchObject({ submitted_by: { role: "RUNNER", credential_id: runner.credential.credential_id } });
  });

  only("never stores a result after a revocation was answered", async () => {
    // Signing key and credential are revoked while uploads are under way.
    for (const what of ["key", "credential"] as const) {
      const target = await newProject(what);
      const source = await recordRun(target);
      const runner = await credential(target.id, "runner");
      const results = await Promise.all(Array.from({ length: 6 }, () => replayOf(source)));
      const signed = await Promise.all(results.map(async (r) => signReplay(target, source, r, { challenge: await challenge(source.identity.run_id, runner.key) })));
      let revokedAt = 0;
      const uploads = results.map(async (r, i) => {
        const result = await uploadReplay(source.identity.run_id, r, signed[i], runner.key);
        return { status: result.status, id: r.replay_id };
      });
      const revoke = (what === "key" ? revokeRunnerKey(target.id, target.keyId, "COMPROMISED") : revokeCredential(target.id, runner.credential.credential_id))
        .then(() => { revokedAt = Date.now(); });
      const done = await Promise.all(uploads);
      await revoke;
      expect((await listReplaysForRun(source.identity.run_id)).map((r) => r.replay_id).sort()).toEqual(done.filter((d) => d.status === 201).map((d) => d.id).sort());
      for (const r of await listReplaysForRun(source.identity.run_id)) {
        expect(Date.parse((r.attribution as { verified_at: string }).verified_at)).toBeLessThanOrEqual(revokedAt);
      }
      const late = await replayOf(source);
      const lateSigned = await signReplay(target, source, late);
      expect([401, 422]).toContain((await uploadReplay(source.identity.run_id, late, lateSigned, runner.key)).status);
      if (what === "credential") expect(await credentialStillValid(runner.credential.credential_id)).toBe(false);
    }
  });
});
