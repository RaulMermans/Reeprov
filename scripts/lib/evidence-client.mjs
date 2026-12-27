/** What the durability campaigns share: an agent that records, and a runner that replays and signs. */
import assert from "node:assert/strict";
import process from "node:process";
import { baselineFingerprint, generateRunnerKey, readPrivateKey, resultDigest, signEnvelope } from "../../lib/core/attestation/envelope";
import { runHostReplay } from "../../lib/core/external/hostRunner";
import { ReeprovClient, createCapturingDependencies } from "../../packages/client-typescript/src/index";
import { BASELINE, LIVE, corpusHost } from "../../tests/s28/corpusHost";

export const host = corpusHost(BASELINE);
let counter = 0;
export const unique = (name) => `${name}-${Date.now().toString(36)}-${process.pid}-${counter++}`;
export const large = (tag) => ({ tag, text: "x".repeat(9_000) });

export const eventOf = (run_id, event_id, more = {}) => ({
  event_id, run_id, workflow_id: "w", timestamp: new Date().toISOString(), event_type: "node_completed", node_id: event_id, status: "completed", ...more,
});
export const callOf = (run_id, boundary_id, output = { ok: true }) => ({ run_id, boundary_id, boundary_type: "tool_call", name: "t", input: { boundary_id }, output });
export const startOf = (run_id, projectId) => ({ run_id, project_id: projectId, project_name: projectId, workflow_id: "w", summary: "s" });

/** A project with its ingest key, a runner credential and a registered signing key. */
export async function newProject(studio, name = "project") {
  const id = unique(name);
  const { rawIngestKey } = await studio.ok("POST", "/api/projects", { id, name: id });
  const key = generateRunnerKey();
  await studio.ok("POST", `/api/projects/${id}/runner-keys`, { name: "runner", public_key: key.publicKeyPem });
  const { key: runnerCredential, credential } = await studio.ok("POST", `/api/projects/${id}/credentials`, { role: "runner", label: "campaign" });
  return { id, ingestKey: rawIngestKey, privateKey: key.privateKeyPem, keyId: key.keyId, runnerCredential, credentialId: credential.credential_id };
}

/** A finished run of the reference agent, recorded through the published SDK's code over HTTP. */
export async function recordRun(studio, project) {
  const client = new ReeprovClient({ url: studio.url, ingestKey: project.ingestKey, projectId: project.id, workflowId: "w", failOpen: false });
  const { run_id } = await client.startRun({ summary: "s", run_id: unique("run") });
  const state = { results: {}, padding: "p".repeat(6_000) };
  const register = (checkpoint_id, step_index, resume_step_index, position, after) => client.registerCheckpoint({
    run_id, checkpoint_id, step_id: host.steps[step_index], step_index, position, resume_step_index, state: after, adapter: host.identity,
  });
  await register("start", 0, 0, "BEFORE_STEP", state);
  const { output } = await host.run({
    state, fromStepIndex: 0, deps: createCapturingDependencies(client, run_id, LIVE),
    hooks: { onStepComplete: async (i, id, after) => { if (id === "fetch") await register("after_fetch", i, i + 1, "AFTER_STEP", after); } },
  });
  await client.completeRun({ run_id, summary: "done", output });
  return run_id;
}

/** Replays a run in this process and signs the result, as the CLI does. */
export async function signedReplay(studio, project, runId) {
  const source = await studio.api("GET", `/api/runs/${runId}/canonical?content=inline`, undefined, project.runnerCredential);
  assert.equal(source.status, 200, JSON.stringify(source.body).slice(0, 300));
  const replay = await runHostReplay({ source: source.body, adapter: host });
  assert.equal(replay.verification, "VERIFIED", JSON.stringify(replay.divergences));
  const { body } = await studio.api("POST", `/api/runs/${runId}/result-challenges`, {}, project.runnerCredential);
  assert.ok(body.challenge, JSON.stringify(body));
  const attestation = signEnvelope({
    result_type: "HOST_REPLAY", result_id: replay.replay_id, project_id: project.id, run_id: runId, experiment_id: null,
    adapter: { adapter_id: host.identity.adapter_id, adapter_version: host.identity.adapter_version }, host_contract_version: "1.0",
    baseline_fingerprint: baselineFingerprint(source.body), checkpoint_id: replay.host_execution.checkpoint_id, result_digest: resultDigest(replay), challenge: body.challenge,
  }, readPrivateKey(project.privateKey));
  return { replay, attestation };
}

/** What the server has of a run: ids that a caller compares with what was acknowledged. */
export async function storedEvidence(studio, runId) {
  const { status, body } = await studio.api("GET", `/api/runs/${runId}/canonical`);
  if (status === 404) return null;
  assert.equal(status, 200, `canonical ${runId}: ${status} ${JSON.stringify(body).slice(0, 300)}`);
  const replays = await studio.ok("GET", `/api/runs/${runId}/replays`);
  return {
    status: body.execution.status,
    events: body.trajectory.map((s) => s.step_id),
    boundaries: body.boundaries.map((b) => b.boundary_id),
    checkpoints: body.checkpoints.map((c) => c.checkpoint_id),
    replays: replays.replays.map((r) => r.replay_id),
    trust: replays.trust,
  };
}
