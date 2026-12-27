/** A project with every kind of record that an archive carries, and stores to move it between. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { GET as contextGet } from "@/app/api/runs/[runId]/context-intelligence/route";
import { GET as memoryGet } from "@/app/api/runs/[runId]/memory-intelligence/route";
import { revokeRunnerKey, registerRunnerKey } from "@/lib/core/attestation/registry";
import { generateRunnerKey } from "@/lib/core/attestation/envelope";
import { _resetContentStore } from "@/lib/core/capture/contentStore";
import { saveCapabilityDriftReport, saveCapabilitySnapshot } from "@/lib/core/capability/persistence";
import { canonicalJsonStringify, computeSha256 } from "@/lib/core/capture/hashing";
import { compareRuns } from "@/lib/core/comparison/comparator";
import { saveRunComparison } from "@/lib/core/comparison/persistence";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { experimentDefinitionSchema, experimentResultSchema } from "@/lib/core/contracts/experiment";
import { capabilityDriftReportSchema, capabilitySnapshotSchema } from "@/lib/core/contracts/capability";
import { policyBehaviorSnapshotSchema, policyDriftReportSchema } from "@/lib/core/contracts/policyDrift";
import { computeReleaseEvidenceHash, releaseEvidenceSnapshotSchema } from "@/lib/core/contracts/releaseEvidence";
import { saveExperimentDefinition, saveExperimentResult } from "@/lib/core/experiment/persistence";
import { createInvestigation } from "@/lib/core/investigation/service";
import { savePolicyBehaviorSnapshot, savePolicyDriftReport } from "@/lib/core/policyDrift/persistence";
import { saveReleaseEvidenceSnapshot } from "@/lib/core/releases/persistence";
import { _resetDbClient, closeDb } from "@/lib/db/client";
import { _resetMigrationFlag, ensureSchema } from "@/lib/db/migrate";
import { PG_URL } from "../s26/helpers";
import { context, credential, forkOf, newProject, OWNER, recordRun, replayOf, request, signFork, signReplay, unique, uploadFork, uploadReplay, type TestProject } from "../s29/helpers";
import { startInProcessReeprov, type InProcessReeprov } from "../s13/inProcessReeprov";
import { datasetProject, gate, outcome, storeRun } from "../s32/helpers";

const AT = "2026-01-02T03:04:05.678Z";
export type Backend = "files" | "PostgreSQL";
export const BACKENDS: Backend[] = PG_URL ? ["files", "PostgreSQL"] : ["files"];

/** Separate stores of both kinds in one test, one of them active at a time. */
export class Stores {
  private server!: InProcessReeprov;
  private dirs: string[] = [];
  private databases: string[] = [];
  private admin = PG_URL ? postgres(PG_URL, { max: 1, onnotice: () => undefined }) : undefined;

  async open(): Promise<this> {
    _resetContentStore();
    this.server = await startInProcessReeprov();
    process.env["REEPROV_ACCESS_KEY"] = OWNER;
    process.env["FORCE_FILE_STORE"] = "1";
    return this;
  }

  async create(kind: Backend): Promise<() => Promise<void>> {
    const dir = await mkdtemp(join(tmpdir(), "s34-"));
    this.dirs.push(dir);
    let url: string | undefined;
    if (kind === "PostgreSQL") {
      const name = `s34_${process.pid}_${Date.now().toString(36)}_${this.databases.length}`;
      await this.admin!.unsafe(`CREATE DATABASE ${name}`);
      this.databases.push(name);
      const target = new URL(PG_URL!);
      target.pathname = `/${name}`;
      url = target.href;
    }
    return async () => {
      await closeDb().catch(() => undefined);
      _resetDbClient();
      _resetMigrationFlag();
      for (const key of ["REEPROV_STORE_DIR", "REEPROV_HOME"]) process.env[key] = dir;
      if (url) process.env["DATABASE_URL"] = url;
      else delete process.env["DATABASE_URL"];
      if (url) await ensureSchema();
    };
  }

  async close(): Promise<void> {
    await closeDb().catch(() => undefined);
    _resetDbClient();
    _resetMigrationFlag();
    delete process.env["DATABASE_URL"];
    delete process.env["FORCE_FILE_STORE"];
    delete process.env["REEPROV_ACCESS_KEY"];
    for (const name of this.databases) await this.admin!.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await this.admin?.end();
    for (const dir of this.dirs) await rm(dir, { recursive: true, force: true });
    await this.server.restore();
  }
}

export interface FullProject {
  project: TestProject;
  runId: string;
  forkId: string;
  replayId: string;
  passGate: string;
  failGate: string;
  baselineId: string;
  candidates: Array<{ case_id: string; run_id: string }>;
  secrets: string[];
}

export const LARGE = "payload ".repeat(2_000);

export async function fullProject(): Promise<FullProject> {
  const project = await newProject("port");
  const source = await recordRun(project);
  const runId = source.identity.run_id;
  const replay = await replayOf(source);
  const child = await forkOf(source);
  for (const [answer, status] of [
    [await uploadReplay(runId, replay, await signReplay(project, source, replay)), 201],
    [await uploadFork(runId, child, await signFork(project, source, child)), 201],
  ] as const) if (answer.status !== status) throw new Error(JSON.stringify(answer));

  const old = generateRunnerKey();
  await registerRunnerKey({ projectId: project.id, name: "old", publicKey: old.publicKeyPem });
  await revokeRunnerKey(project.id, old.keyId, "COMPROMISED");
  const reader = await credential(project.id, "read", true);

  const graded = await datasetProject(project.id);
  const good = await graded.candidate({ a: "high", b: "low" });
  const bad = await graded.candidate({ a: "low", b: "low" });
  const [passed, failed] = [await gate({ baseline_id: graded.baselineId, case_runs: good }), await gate({ baseline_id: graded.baselineId, case_runs: bad })];
  if (passed.body.status !== "PASS" || failed.body.exit_code === 0) throw new Error(JSON.stringify([passed.body, failed.body]));

  await storeRun(unique("open"), project.id, { execution: { status: "running", started_at: AT, summary: "" } });
  await storeRun(unique("big"), project.id, { ...outcome("high"), boundaries: [{
    boundary_id: "b1", sequence_index: 0, boundary_type: "tool_call", name: "t", timestamp: AT, input: stored(LARGE),
  }] });

  const [a, b] = [(await getCanonicalRun(graded.runs.a))!, (await getCanonicalRun(bad[0]!.run_id))!];
  await saveRunComparison(await compareRuns(a, b, { projectId: project.id }));
  await createInvestigation({ projectId: project.id, title: "Why did it regress?", baselineRunId: graded.runs.a });
  for (const get of [contextGet, memoryGet]) {
    const response = await get(request(`/api/runs/${runId}/x`, OWNER) as never, context(runId) as never);
    if (response.status !== 200) throw new Error(await response.text());
  }
  const experiment_id = unique("campaign");
  await saveExperimentDefinition(experimentDefinitionSchema.parse({ experiment_id, name: "c", baseline_run_id: graded.runs.a, eval_suite_id: graded.suiteId, eval_suite_version: 1, dataset_id: graded.datasetId, dataset_version: 1, created_at: AT }));
  await saveExperimentResult(experimentResultSchema.parse({
    experiment_id, status: "COMPLETED", baseline_arm_id: "base", arms: [], trial_summaries: [], aggregates: [], candidate_ranking: [], recommendation_basis: "none", created_at: AT, completed_at: AT,
    budget_consumed: { cost_usd: 0, candidate_cost_usd: 0, grader_cost_usd: 0, trials_executed: 0, duration_ms: 0 },
  }));
  const [cap, pol] = [unique("cap"), unique("pol")];
  await saveCapabilitySnapshot(capabilitySnapshotSchema.parse({ capability_snapshot_id: cap, project_id: project.id, agent_id: "agent", agent_version: "1", configuration_hash: "h", suite_id: graded.suiteId, suite_version: 1, captured_at: AT, dimensions: [] }));
  await saveCapabilityDriftReport(capabilityDriftReportSchema.parse({ report_id: unique("capdrift"), baseline_snapshot_id: cap, candidate_snapshot_id: cap, agent_id: "agent", baseline_version: "1", candidate_version: "1", dimensions: [], drift_summary: "", overall_drift: "UNCHANGED", created_at: AT }));
  await savePolicyBehaviorSnapshot(policyBehaviorSnapshotSchema.parse({ policy_snapshot_id: pol, project_id: project.id, run_id: runId, policy_id: "p", policy_version: 1, configuration_hash: "h", captured_at: AT }));
  await savePolicyDriftReport(policyDriftReportSchema.parse({ drift_report_id: unique("poldrift"), baseline_snapshot_id: pol, candidate_snapshot_id: pol, baseline_run_id: runId, candidate_run_id: runId, declared_version_delta: { baseline: 1, candidate: 1, changed: false }, has_critical_drift: false, summary: "", created_at: AT }));
  const release = { release_evidence_id: unique("rel"), project_id: project.id, release_version: "1", agent_id: "agent", configuration_hash: "h", capability_snapshot_id: cap, policy_snapshot_id: pol, eval_suite_id: graded.suiteId, eval_suite_version: 1, regression_gate_result_id: passed.body.gate_id, regression_gate_status: "PASS", created_at: AT, metadata: {} } as const;
  await saveReleaseEvidenceSnapshot(releaseEvidenceSnapshotSchema.parse({ ...release, evidence_hash: computeReleaseEvidenceHash(release) }));

  return {
    project, runId, forkId: child.identity.run_id, replayId: replay.replay_id, baselineId: graded.baselineId, candidates: good,
    passGate: passed.body.gate_id, failGate: failed.body.gate_id, secrets: [project.ingestKey, project.privateKey, reader.key, OWNER],
  };
}

/** A payload that is kept apart from the run. */
function stored(content: unknown) {
  const hash = computeSha256(canonicalJsonStringify(content));
  return { captured: true, content, content_ref: `blob:${hash}`, hash };
}
