/** A recorded run, a runner that replays it, and signed uploads through the real route handlers. */
import { POST as postForks } from "@/app/api/runs/[runId]/forks/route";
import { POST as postReplays } from "@/app/api/runs/[runId]/replays/route";
import { POST as postChallenge } from "@/app/api/runs/[runId]/result-challenges/route";
import { issueCredential, type CredentialRole } from "@/lib/auth/projectCredentials";
import {
  baselineFingerprint, generateRunnerKey, readPrivateKey, resultDigest, signEnvelope, type ResultEnvelope, type SignedEnvelope,
} from "@/lib/core/attestation/envelope";
import { registerRunnerKey } from "@/lib/core/attestation/registry";
import { _resetContentStore } from "@/lib/core/capture/contentStore";
import { inlinePayloads } from "@/lib/core/capture/payloads";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import { runHostFork, runHostReplay } from "@/lib/core/external/hostRunner";
import type { ReplayResult } from "@/lib/core/replay/contracts";
import { ProjectStore } from "@/lib/projects/projectStore";
import { ReeprovClient, createCapturingDependencies } from "@/packages/client-typescript/src/index";
import { startInProcessReeprov, type InProcessReeprov } from "../s13/inProcessReeprov";
import { PG_URL, stopPostgres, usePostgres } from "../s26/helpers";
import { BASELINE, LIVE, corpusHost } from "../s28/corpusHost";

export const OWNER = "s29-owner-key";
export const host = corpusHost(BASELINE);
let counter = 0;
export const unique = (name: string) => `${name}-${Date.now().toString(36)}-${counter++}`;

export async function startBackend(postgres: boolean): Promise<InProcessReeprov> {
  _resetContentStore(); // Another test file may have left its in-memory store.
  const server = await startInProcessReeprov();
  process.env["REEPROV_ACCESS_KEY"] = OWNER;
  if (postgres) await usePostgres();
  return server;
}

export async function stopBackend(server: InProcessReeprov, postgres: boolean): Promise<void> {
  if (postgres) await stopPostgres();
  await server.restore();
  delete process.env["REEPROV_ACCESS_KEY"];
}

export const backends = [["files", false], ["PostgreSQL", true]] as const;
export const unavailable = (postgres: boolean) => postgres && !PG_URL;

export interface TestProject { id: string; ingestKey: string; privateKey: string; publicKey: string; keyId: string }

export async function newProject(name = "project"): Promise<TestProject> {
  const id = unique(name);
  const { rawIngestKey } = await ProjectStore.createProject({ id, name: id });
  const key = generateRunnerKey();
  await registerRunnerKey({ projectId: id, name: `${name}-runner`, publicKey: key.publicKeyPem });
  return { id, ingestKey: rawIngestKey, privateKey: key.privateKeyPem, publicKey: key.publicKeyPem, keyId: key.keyId };
}

export const credential = async (projectId: string, role: CredentialRole, includeContent = false) =>
  (await issueCredential({ projectId, role, label: "test", includeContent }));

/** A finished run with recorded calls and two registered checkpoints. */
export async function recordRun(project: TestProject): Promise<RunArtifact> {
  const client = new ReeprovClient({ url: "http://reeprov.test", ingestKey: project.ingestKey, projectId: project.id, workflowId: "w", failOpen: false });
  const { run_id } = await client.startRun({ summary: "private summary", run_id: unique("run_s29") });
  await client.registerCheckpoint({ run_id, checkpoint_id: "start", step_id: "plan", step_index: 0, position: "BEFORE_STEP", resume_step_index: 0, state: { results: {} }, adapter: host.identity });
  const { output } = await host.run({
    state: { results: {} }, fromStepIndex: 0, deps: createCapturingDependencies(client, run_id, LIVE),
    hooks: {
      onStepComplete: async (i, id, after) => {
        if (id !== "fetch") return;
        await client.registerCheckpoint({ run_id, checkpoint_id: "after_fetch", step_id: id, step_index: i, position: "AFTER_STEP", resume_step_index: i + 1, state: after, adapter: host.identity });
      },
    },
  });
  await client.completeRun({ run_id, summary: "private summary", output });
  return (await getCanonicalRun(run_id))!;
}

export const replayOf = (source: RunArtifact, checkpointId?: string): Promise<ReplayResult> => runHostReplay({ source, adapter: host, checkpointId });

export async function forkOf(source: RunArtifact): Promise<RunArtifact> {
  const fork = await runHostFork({ source, adapter: host, checkpointId: "after_fetch", mutations: [] });
  return inlinePayloads(fork.child_artifact!);
}

export const context = (runId: string) => ({ params: Promise.resolve({ runId }) });

export function request(path: string, key: string | undefined, body?: unknown, method = body === undefined ? "GET" : "POST"): Request {
  return new Request(`http://127.0.0.1:3000${path}`, {
    method,
    headers: { "content-type": "application/json", host: "127.0.0.1:3000", ...(key ? { "x-reeprov-key": key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function answer(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, never> & { errors?: string[]; status?: string; attribution?: string } };
}

export async function challenge(runId: string, key = OWNER): Promise<string> {
  const { status, body } = await answer(await postChallenge(request(`/api/runs/${runId}/result-challenges`, key, {}), context(runId)));
  if (status !== 201) throw new Error(`no challenge: ${status} ${JSON.stringify(body)}`);
  return (body as unknown as { challenge: string }).challenge;
}

type EnvelopeFields = Omit<ResultEnvelope, "envelope_version" | "key_id" | "issued_at">;

export async function signReplay(project: TestProject, source: RunArtifact, replay: ReplayResult, change: Partial<EnvelopeFields> = {}): Promise<SignedEnvelope> {
  return signEnvelope({
    result_type: "HOST_REPLAY", result_id: replay.replay_id, project_id: project.id, run_id: source.identity.run_id, experiment_id: null,
    adapter: replay.host_execution?.adapter ? { adapter_id: replay.host_execution.adapter.adapter_id, adapter_version: replay.host_execution.adapter.adapter_version } : null,
    host_contract_version: "1.0", baseline_fingerprint: baselineFingerprint(source), checkpoint_id: replay.host_execution?.checkpoint_id ?? null,
    result_digest: resultDigest(replay), challenge: change.challenge ?? await challenge(source.identity.run_id), ...change,
  }, readPrivateKey(project.privateKey));
}

export async function signFork(project: TestProject, source: RunArtifact, child: RunArtifact, change: Partial<EnvelopeFields> = {}): Promise<SignedEnvelope> {
  return signEnvelope({
    result_type: "HOST_FORK", result_id: child.identity.run_id, project_id: project.id, run_id: source.identity.run_id, experiment_id: null,
    adapter: { adapter_id: host.identity.adapter_id, adapter_version: host.identity.adapter_version },
    host_contract_version: "1.0", baseline_fingerprint: baselineFingerprint(source), checkpoint_id: "after_fetch",
    result_digest: resultDigest(child), challenge: change.challenge ?? await challenge(source.identity.run_id), ...change,
  }, readPrivateKey(project.privateKey));
}

export const uploadReplay = async (runId: string, replay: unknown, attestation?: unknown, key = OWNER) =>
  answer(await postReplays(request(`/api/runs/${runId}/replays`, key, { replay, attestation }), context(runId)));

export const uploadFork = async (runId: string, child: unknown, attestation?: unknown, key = OWNER) =>
  answer(await postForks(request(`/api/runs/${runId}/forks`, key, { child_artifact: child, attestation }), context(runId)));
