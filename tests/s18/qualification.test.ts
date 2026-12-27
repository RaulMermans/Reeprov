/**
 * Sprint 18 real incident-triage experiment: host replay, host fork, compare, eval, verify, persist.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReeprovClient } from "@/packages/client-typescript/src/index";
import { runIncidentTriage } from "@/examples/external-agents/incident-triage/agent.mjs";
import { createHostAdapter } from "@/examples/external-agents/incident-triage/adapter.mjs";
import suiteJson from "@/examples/external-agents/incident-triage/eval-suite.json";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { runHostFork, runHostReplay } from "@/lib/core/external/hostRunner";
import { baselineFingerprint, generateRunnerKey, readPrivateKey, resultDigest, signEnvelope } from "@/lib/core/attestation/envelope";
import { registerRunnerKey } from "@/lib/core/attestation/registry";
import { saveReplayResult } from "@/lib/core/replay/persistence";
import { ProjectStore } from "@/lib/projects/projectStore";
import { evalSuiteSchema } from "@/lib/core/contracts/evalDefinitions";
import { saveEvalSuite } from "@/lib/core/evals/persistence";
import { createInvestigation } from "@/lib/core/investigation/service";
import {
  associateCandidate,
  compareExperiment,
  createExperiment,
  evaluateExperiment,
  verifyExperiment,
} from "@/lib/core/investigation/experimentWorkflow";
import { recordResolution } from "@/lib/core/investigation/service";
import { startInProcessReeprov, INGEST_KEY, type InProcessReeprov } from "../s13/inProcessReeprov";
import type { ExperimentMutation } from "@/lib/core/contracts/lineage";

const suite = evalSuiteSchema.parse(suiteJson);
const POLICY_V2: ExperimentMutation[] = [
  { mutation_id: "mut_policy_v2_impact", mutation_type: "state_patch", target_identifier: "/config/triage_policy/consider_customer_impact", description: "Consider customer impact (policy v2)", mutated_value: true },
  { mutation_id: "mut_policy_v2_version", mutation_type: "state_patch", target_identifier: "/config/triage_policy/version", description: "Policy version v2", mutated_value: "v2" },
];

let srv: InProcessReeprov;
let outbox: string;
beforeEach(async () => {
  srv = await startInProcessReeprov();
  process.env["REEPROV_ACCESS_KEY"] = "s18-access";
  process.env["AGENTPULSE_ACCESS_KEY"] = "s18-access";
  outbox = await mkdtemp(join(tmpdir(), "s18-outbox-"));
});
afterEach(async () => {
  delete process.env["REEPROV_ACCESS_KEY"];
  await srv.restore();
});

describe("S18 incident-triage qualification", () => {
  it("captures, forks, evaluates, and derives verification without caller labels", async () => {
    const client = new ReeprovClient({
      url: "http://reeprov.test",
      ingestKey: INGEST_KEY,
      projectId: "s13-triage",
      projectName: "S13",
      workflowId: "incident_triage",
      failOpen: false,
      maxRetries: 2,
    });
    try {
      await ProjectStore.createProject({ id: "s13-triage", name: "S13" });
    } catch { /* exists */ }
    const live = await runIncidentTriage({ client, outboxDir: outbox });
    const baseline = (await getCanonicalRun(live.run_id))!;
    await saveEvalSuite(suite);

    const ticketsBefore = (await readFile(join(outbox, "tickets.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).length;
    const adapter = createHostAdapter();
    const replay = await runHostReplay({ source: baseline, adapter });
    expect(replay.verification).toBe("VERIFIED");
    const key = generateRunnerKey();
    await registerRunnerKey({ projectId: "s13-triage", name: "laptop", publicKey: key.publicKeyPem });
    const signedReplay: typeof replay = {
      ...replay,
      attribution: {
        status: "SIGNED", runner_name: "laptop", public_key: key.publicKeyPem, verified_at: replay.completed_at, stored_content: "AS_SIGNED", submitted_by: { role: "RUNNER" },
        signed: signEnvelope({
          result_type: "HOST_REPLAY", result_id: replay.replay_id, project_id: "s13-triage", run_id: live.run_id, experiment_id: null, adapter: null,
          host_contract_version: "1.0", baseline_fingerprint: baselineFingerprint(baseline), checkpoint_id: null, result_digest: resultDigest(replay), challenge: "c",
        }, readPrivateKey(key.privateKeyPem)),
      },
    };
    await saveReplayResult(signedReplay);
    const fork = await runHostFork({
      source: baseline,
      adapter,
      checkpointId: "after_evidence",
      mutations: POLICY_V2,
    });
    expect(fork.child_artifact).toBeTruthy();
    await saveCanonicalRun(fork.child_artifact!);
    const ticketsAfter = (await readFile(join(outbox, "tickets.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).length;
    expect(ticketsAfter).toBe(ticketsBefore);

    const inv = await createInvestigation({
      projectId: "s13-triage",
      baselineRunId: live.run_id,
      title: "Incorrect escalation",
      actor: "s18",
    });
    const created = await createExperiment(inv.id, inv.version, {
      mode: "controlled_checkpoint_fork",
      checkpointId: "after_evidence",
      mutations: POLICY_V2,
      runtimeAdapterId: "example.incident-triage",
      evaluationSuiteId: suite.suite_id,
      evaluationSuiteVersion: suite.version,
    });
    let current = await associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, fork.child_artifact!.identity.run_id, {
      replayId: replay.replay_id,
      correlationNonce: created.experiment.hostCorrelation?.nonce,
    });
    const expId = created.experiment.id;
    current = await compareExperiment(current.id, current.version, expId);
    current = await evaluateExperiment(current.id, current.version, expId, suite.suite_id, suite.version);
    // A stored result that is no longer what its runner signed carries no decision.
    await saveReplayResult({ ...signedReplay, limitations: ["edited in the store"] });
    const edited = await verifyExperiment(current.id, current.version, expId);
    expect(edited.verification.decision).toBe("INCOMPATIBLE_EVIDENCE");
    await saveReplayResult(signedReplay);
    current = edited.investigation;
    const verified = await verifyExperiment(current.id, current.version, expId);
    // Who produced the evidence stands next to the decision, and does not change it.
    const attributed = verified.verification.evidenceRefs.filter((ref) => ref.attribution).map((ref) => [ref.kind, ref.attribution!.status, ref.attribution!.runner_name]);
    expect(attributed).toEqual([["replay_result", "SIGNED", "laptop"], ["fork_result", "UNSIGNED", undefined]]);
    expect(verified.verification.decision).toBe("VERIFIED_IMPROVEMENT");

    const resolved = await recordResolution(verified.investigation.id, verified.investigation.version, {
      kind: "verified_improvement",
      summary: "Authoritative verification derived from replay, fork, comparison and evaluations.",
      experimentId: expId,
    });
    expect(resolved.resolution?.verificationStatus).toBe("verified");
    // eslint-disable-next-line no-console
    const demoEvidence = {
      generatedAt: new Date().toISOString(),
      source: "tests/s18/qualification.test.ts",
      fixture: false,
      investigationId: resolved.id,
      experimentId: expId,
      baselineRunId: live.run_id,
      candidateRunId: fork.child_artifact!.identity.run_id,
      replayId: replay.replay_id,
      comparisonId: resolved.workflowExperiments.at(-1)?.comparisonRef,
      evaluationRefs: resolved.workflowExperiments.at(-1)?.evaluationRefs,
      verificationId: resolved.verificationRecords.at(-1)?.id,
      decision: resolved.verificationRecords.at(-1)?.decision,
      note: "Sanitized identifiers from the incident-triage host harness. Scores are whatever the current harness produced.",
    };
    console.info(JSON.stringify(demoEvidence));
    // Tracked evidence changes only on request, never as a side effect of a test run.
    if (process.env["REEPROV_WRITE_EVIDENCE"] === "1") {
      await mkdir("docs/testing", { recursive: true });
      await writeFile("docs/testing/s19-incident-triage-demo.json", `${JSON.stringify(demoEvidence, null, 2)}\n`);
    }

    const probe = spawnSync(process.execPath, ["--import", "tsx", "-e", `
      import { getInvestigation } from "./lib/core/investigation/persistence.ts";
      const inv = await getInvestigation(${JSON.stringify(resolved.id)});
      if (!inv?.resolution || inv.workflowExperiments.length < 1) process.exit(2);
      process.stdout.write(JSON.stringify({ id: inv.id, decision: inv.verificationRecords.at(-1)?.decision, status: inv.status }));
    `], {
      cwd: process.cwd(),
      env: { ...process.env, REEPROV_STORE_DIR: srv.storeDir, REEPROV_HOME: srv.storeDir, AGENTPULSE_STORE_DIR: srv.storeDir },
      encoding: "utf8",
    });
    expect(probe.status, probe.stderr).toBe(0);
    const reopened = JSON.parse(probe.stdout) as { decision?: string; status: string };
    expect(reopened.status).toBe("resolved");
    expect(reopened.decision).toBe("VERIFIED_IMPROVEMENT");
  }, 60_000);

  it("rejects an unrelated evaluation as verified improvement", async () => {
    const client = new ReeprovClient({
      url: "http://reeprov.test", ingestKey: INGEST_KEY, projectId: "s13-triage",
      projectName: "S13", workflowId: "incident_triage", failOpen: false, maxRetries: 2,
    });
    try { await ProjectStore.createProject({ id: "s13-triage", name: "S13" }); } catch { /* exists */ }
    const live = await runIncidentTriage({ client, outboxDir: outbox });
    const inv = await createInvestigation({ projectId: "s13-triage", baselineRunId: live.run_id, title: "neg", actor: "s18" });
    await expect(recordResolution(inv.id, inv.version, {
      kind: "verified_improvement",
      summary: "nope",
    })).rejects.toMatchObject({ code: "unverified_claim" });
  }, 30_000);
});
