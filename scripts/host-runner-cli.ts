/**
 * Developer-side host runner commands.
 *
 *   reeprov host-replay --run <id|file.json> --adapter <module> [--checkpoint <id>]
 *                       [--allow-partial] [--mutations <file.json>] [--server <url>]
 *                       [--upload] [--sign-key <private.pem>]
 *                       [--out <file.json>] [--json]
 *   reeprov host-fork   --run <id|file.json> --adapter <module> --checkpoint <id>
 *                       --mutations <file.json> [--server <url>] [--upload] [--sign-key <private.pem>]
 *                       [--out <file.json>] [--json]
 *
 *   reeprov host-describe --adapter <module> [--json]
 *
 * The adapter module is the developer's own agent code. It is loaded and
 * executed in this CLI process on the developer's machine — never in the
 * Reeprov server. It must export `createHostAdapter()` (or a default factory). For
 * forks it may also export `createCandidateDependencies()`, which returns the
 * sandboxed `callModel` / `streamModel` that answer model calls the recording
 * does not have.
 *
 * --server reads evidence from (and with --upload, writes results to) a
 * running Reeprov instance, with the project's runner credential in
 * REEPROV_RUNNER_CREDENTIAL (or the owner's REEPROV_ACCESS_KEY); without it,
 * the local store is used.
 *
 * --sign-key <private.pem> (or REEPROV_RUNNER_KEY_FILE) signs what is uploaded.
 * A runner credential requires it. The private key stays on this machine.
 * --experiment <id> binds the signature to an experiment.
 */

import { readFile, writeFile } from "node:fs/promises";
import type { KeyObject } from "node:crypto";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runArtifactSchema, type RunArtifact } from "../lib/core/contracts/runArtifact";
import type { ExperimentMutation, ResumeAdapterIdentity } from "../lib/core/contracts/lineage";
import { getCanonicalRun, saveCanonicalRun } from "../lib/core/capture/persistence";
import { inlinePayloads } from "../lib/core/capture/payloads";
import { saveReplayResult } from "../lib/core/replay/persistence";
import { baselineFingerprint, keyFingerprint, readPrivateKey, resultDigest, signEnvelope, type ResultEnvelope, type SignedEnvelope } from "../lib/core/attestation/envelope";
import { HOST_CONTRACT_VERSION } from "../packages/client-typescript/src/host";
import { parseFlags, type Flags } from "./lib/flags";
import { getReeprovEnv } from "../lib/config/env";
import { describeHostAdapter, runHostFork, runHostReplay, type AnyHost, type HostForkOptions } from "../lib/core/external/hostRunner";
import { replayClaimErrors, validateUploadedFork } from "../lib/core/external/uploadValidation";

export const HOST_RUNNER_COMMANDS = ["host-replay", "host-fork", "host-describe"] as const;

/** A runner needs only its own credential. The owner's key also works. */
function serverKey(): string {
  const key = getReeprovEnv("REEPROV_RUNNER_CREDENTIAL") ?? getReeprovEnv("REEPROV_ACCESS_KEY");
  if (!key) throw new Error("REEPROV_RUNNER_CREDENTIAL (or REEPROV_ACCESS_KEY) is required with --server.");
  return key;
}

/** Read before the host runs, so a wrong key file fails before the work is done. */
async function signingKey(flags: Flags): Promise<KeyObject | undefined> {
  const path = typeof flags["sign-key"] === "string" ? flags["sign-key"] : getReeprovEnv("REEPROV_RUNNER_KEY_FILE");
  return path ? readPrivateKey(await readFile(resolve(path), "utf8")) : undefined;
}

/**
 * Sends a result, signed when there is a key. The challenge is requested only
 * now: it is valid for minutes, and a replay can take longer.
 */
async function upload(
  server: string,
  source: RunArtifact,
  key: KeyObject | undefined,
  kind: "replays" | "forks",
  field: "replay" | "child_artifact",
  result: unknown,
  about: Pick<ResultEnvelope, "result_type" | "result_id" | "adapter" | "checkpoint_id" | "experiment_id">,
): Promise<string> {
  const base = `/api/runs/${encodeURIComponent(source.identity.run_id)}`;
  let attestation: SignedEnvelope | undefined;
  if (key) {
    const issued = await serverRequest(server, `${base}/result-challenges`, { method: "POST", body: "{}" });
    if (issued.status !== 201) throw new Error(`The server issued no challenge: HTTP ${issued.status} ${JSON.stringify(issued.body)}`);
    attestation = signEnvelope({
      ...about,
      project_id: source.identity.project_id,
      run_id: source.identity.run_id,
      host_contract_version: HOST_CONTRACT_VERSION,
      baseline_fingerprint: baselineFingerprint(source),
      result_digest: resultDigest(result),
      challenge: (issued.body as { challenge: string }).challenge,
    }, key);
  }
  const res = await serverRequest(server, `${base}/${kind}`, { method: "POST", body: JSON.stringify({ [field]: result, attestation }) });
  if (res.status !== 201 && res.status !== 200) throw new Error(`Upload rejected: HTTP ${res.status} ${JSON.stringify(res.body)}`);
  return (res.body as { attribution?: string }).attribution ?? "UNSIGNED";
}

async function serverRequest(server: string, path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${server.replace(/\/+$/, "")}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-reeprov-key": serverKey(), ...(init?.headers ?? {}) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loadSource(run: string, server?: string): Promise<RunArtifact> {
  if (run.endsWith(".json")) return runArtifactSchema.parse(JSON.parse(await readFile(resolve(run), "utf8")));
  if (server) {
    const res = await serverRequest(server, `/api/runs/${encodeURIComponent(run)}/canonical?content=inline`);
    if (res.status !== 200) throw new Error(`Could not load run ${run} from ${server}: HTTP ${res.status}`);
    return runArtifactSchema.parse(res.body);
  }
  const local = await getCanonicalRun(run);
  if (!local) throw new Error(`Run "${run}" not found in the local store.`);
  return local;
}

async function loadAdapter(modulePath: string) {
  const ext = extname(modulePath);
  if (ext === ".py") {
    throw new Error(
      "UNSUPPORTED_HOST_LANGUAGE: the Reeprov host runner executes JavaScript/TypeScript host adapters only. Python agents can record boundaries and register checkpoints, but host replay/fork of Python code is not supported yet.",
    );
  }
  const mod = (await import(pathToFileURL(resolve(modulePath)).href)) as Record<string, unknown>;
  const factory = (mod["createHostAdapter"] ?? mod["default"]) as ((opts?: unknown) => unknown) | undefined;
  if (typeof factory !== "function") throw new Error(`Adapter module ${modulePath} must export createHostAdapter().`);
  const options = process.env["REEPROV_HOST_ADAPTER_OPTIONS"] ? JSON.parse(process.env["REEPROV_HOST_ADAPTER_OPTIONS"]) : undefined;
  const candidate = mod["createCandidateDependencies"];
  return {
    adapter: factory(options) as AnyHost,
    candidate: (typeof candidate === "function" ? candidate(options) : {}) as { callModel?: HostForkOptions["candidateModel"]; streamModel?: HostForkOptions["candidateStream"] },
  };
}

async function loadMutations(path: string | boolean | undefined): Promise<ExperimentMutation[]> {
  if (typeof path !== "string") return [];
  return JSON.parse(await readFile(resolve(path), "utf8")) as ExperimentMutation[];
}

const adapterOf = (adapter: ResumeAdapterIdentity | undefined): ResultEnvelope["adapter"] =>
  adapter ? { adapter_id: adapter.adapter_id, adapter_version: adapter.adapter_version } : null;

export async function runHostRunnerCli(argv: string[]): Promise<number> {
  const command = argv[0];
  const flags = parseFlags(argv.slice(1));
  const server = typeof flags["server"] === "string" ? flags["server"] : undefined;
  const run = flags["run"];
  const adapterPath = flags["adapter"];
  if (command === "host-describe" && typeof adapterPath === "string") {
    const { adapter, candidate } = await loadAdapter(adapterPath);
    const description = { ...describeHostAdapter(adapter), candidate_dependencies: Object.keys(candidate) };
    if (flags["json"]) console.log(JSON.stringify(description, null, 2));
    else {
      console.log(`${description.adapter?.adapter_id ?? "unknown"}@${description.adapter?.adapter_version ?? "?"}: ${description.compatible ? "compatible" : "not compatible"} with host contract ${description.contract_version}`);
      for (const step of description.steps) console.log(`  ${step.index} ${step.id}${step.resumable ? " (resumable)" : ""}`);
      for (const error of description.errors) console.log(`  ${error}`);
    }
    return description.compatible ? 0 : 1;
  }
  if (typeof run !== "string" || typeof adapterPath !== "string") {
    console.error(`Usage: reeprov ${command} --run <id|file.json> --adapter <module> ...`);
    return 2;
  }
  const source = await loadSource(run, server);
  const { adapter, candidate } = await loadAdapter(adapterPath);
  const checkpointId = typeof flags["checkpoint"] === "string" ? flags["checkpoint"] : undefined;
  let output: unknown;
  let exitCode: number;
  const key = flags["upload"] && server ? await signingKey(flags) : undefined;
  const experimentId = typeof flags["experiment"] === "string" ? flags["experiment"] : null;
  let attribution: string | undefined;

  if (command === "host-replay") {
    const replay = await runHostReplay({
      source,
      adapter,
      checkpointId,
      verification: flags["allow-partial"] ? "ALLOW_PARTIAL" : "EXACT",
      inputMutations: await loadMutations(flags["mutations"]),
    });
    output = replay;
    exitCode = replay.status === "MATCHED" ? 0 : 1;
    if (flags["upload"]) {
      if (server) {
        attribution = await upload(server, source, key, "replays", "replay", replay, {
          result_type: "HOST_REPLAY", result_id: replay.replay_id, experiment_id: experimentId,
          adapter: adapterOf(replay.host_execution?.adapter), checkpoint_id: replay.host_execution?.checkpoint_id ?? null,
        });
      } else {
        const errors = replayClaimErrors(replay, source);
        if (errors.length) throw new Error(errors.join("; "));
        await saveReplayResult(replay);
      }
    }
    if (!flags["json"]) {
      console.log(`Replay ${replay.replay_id}: ${replay.status} · ${replay.verification} · ${replay.boundaries_substituted}/${replay.boundaries_expected} boundaries substituted · ${replay.steps_executed} host steps executed`);
      for (const d of replay.divergences) console.log(`  [${d.divergence_type}] ${d.message}`);
      if (replay.status !== "MATCHED" && replay.divergences.length === 0) for (const reason of replay.limitations) console.log(`  ${reason}`);
    }
  } else if (command === "host-fork") {
    if (!checkpointId) {
      console.error("host-fork requires --checkpoint <id>");
      return 2;
    }
    const fork = await runHostFork({ source, adapter, checkpointId, mutations: await loadMutations(flags["mutations"]), candidateModel: candidate.callModel, candidateStream: candidate.streamModel });
    output = fork;
    exitCode = fork.status === "COMPLETED" ? 0 : 1;
    if (flags["upload"] && fork.child_artifact && fork.status === "COMPLETED") {
      if (server) {
        const child = await inlinePayloads(fork.child_artifact);
        const { adapter: used } = (child.provenance.metadata?.["fork"] ?? {}) as { adapter?: ResumeAdapterIdentity };
        attribution = await upload(server, source, key, "forks", "child_artifact", child, {
          result_type: "HOST_FORK", result_id: child.identity.run_id, experiment_id: experimentId,
          adapter: adapterOf(used), checkpoint_id: child.lineage?.fork_checkpoint_id ?? null,
        });
      } else {
        const validation = validateUploadedFork(source, fork.child_artifact);
        if (!validation.ok) throw new Error(validation.errors.join("; "));
        await saveCanonicalRun(fork.child_artifact);
      }
    }
    if (!flags["json"]) {
      console.log(`Fork ${fork.fork_id}: ${fork.status} · resumed at step ${fork.resume_proof?.first_executed_step_index ?? "-"} · prefix steps re-executed ${fork.resume_proof?.prefix_steps_executed ?? "-"} · side effects blocked ${fork.blocked_side_effects}`);
      for (const e of fork.errors) console.log(`  ${e}`);
    }
  } else {
    return 2;
  }

  if (attribution && !flags["json"]) console.log(`Uploaded: ${attribution === "SIGNED" ? `signed by ${keyFingerprint(key!)}` : "not signed"}`);
  if (typeof flags["out"] === "string") await writeFile(resolve(flags["out"]), JSON.stringify(output, null, 2));
  if (flags["json"]) console.log(JSON.stringify(output, null, 2));
  return exitCode;
}
