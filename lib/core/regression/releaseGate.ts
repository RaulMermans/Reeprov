/**
 * The one way to a stored release decision. HTTP, CLI and Studio call this.
 *
 * It loads what the decision depends on, grades the candidate and the baseline
 * with the same suite, lets `RegressionGateEngine` decide, and stores the
 * decision together with fingerprints of everything it was made from. All of
 * it is one store transaction that holds the runs, so no evidence can change
 * between reading and deciding.
 *
 * docs/evaluation/release-gate.md is the contract.
 */

import { ApiError } from "@/lib/api/errors";
import { EvidenceCorruptError } from "@/lib/storage/fileKey";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";
import { listRunnerKeys, type RunnerKey } from "../attestation/registry";
import { hashPayload } from "../capture/hashing";
import { getCanonicalRun } from "../capture/persistence";
import { compareRuns } from "../comparison/comparator";
import { suiteFingerprint, type EvalCase, type EvalDataset, type EvalSuite, type EvaluationInputs, type EvaluationRun, type GradedRun } from "../contracts/evalDefinitions";
import {
  computeBaselineEvidenceHash, GATE_EXIT_CODE, regressionGatePolicySchema,
  type GateBindings, type RegressionBaseline, type RegressionGateArtifact, type RegressionGatePolicy, type RegressionGateResult, type RegressionReport,
} from "../contracts/regression";
import type { ReplayResult } from "../replay/contracts";
import type { RunArtifact } from "../contracts/runArtifact";
import { gradedEvidenceFingerprint, isFinished } from "../evidence/gradedEvidence";
import { datasetDefect, getEvalDataset, getEvalSuite } from "../evals/persistence";
import { evaluateDataset, evaluateRun } from "../evals/runner";
import { assessReplay } from "../replay/eligibility";
import { listReplaysForRun } from "../replay/persistence";
import { replayTrust } from "../trust/evidenceTrust";
import { RegressionGateEngine, type GateIssue } from "./gate";
import { getRegressionBaseline, getRegressionGatePolicy, getRegressionReport, listRegressionGateResults, listRegressionReports } from "./persistence";

export interface CaseRun { case_id: string; run_id: string }

export interface ReleaseGateRequest {
  baselineId: string;
  /** One run, or one run per case of the baseline's dataset. */
  candidate: { runId: string } | { caseRuns: CaseRun[] };
  /** What the caller believes it is evaluated with. Anything else than the baseline's is not comparable. */
  suite?: { id: string; version: number };
  dataset?: { id: string; version: number };
  policy?: { id: string; version?: number } | RegressionGatePolicy;
  candidateRef?: string;
  persist?: boolean;
  /** Whether the caller may use records of this project. */
  mayUse?: (projectId: string) => boolean;
}

export interface ReleaseDecision {
  gateResult: RegressionGateResult;
  report: RegressionReport;
  artifact: RegressionGateArtifact;
  /** The same request was decided before, and that decision still holds. */
  repeated: boolean;
}

export const DEFAULT_GATE_POLICY: RegressionGatePolicy = regressionGatePolicySchema.parse({
  policy_id: "default_release_policy", version: 1, name: "Standard Production Release Gate",
});

const notFound = (code: string, message: string) => new ApiError(404, code, message, true);

async function resolvePolicy(wanted: ReleaseGateRequest["policy"]): Promise<RegressionGatePolicy> {
  if (!wanted) return DEFAULT_GATE_POLICY;
  if ("policy_id" in wanted) return wanted;
  const version = wanted.version ?? 1;
  if (wanted.id === DEFAULT_GATE_POLICY.policy_id && version === 1) return (await getRegressionGatePolicy(wanted.id, 1)) ?? DEFAULT_GATE_POLICY;
  const policy = await getRegressionGatePolicy(wanted.id, version);
  // Never the default instead: a misspelt name would replace a strict policy.
  if (!policy) throw notFound("policy_not_found", `Gate policy '${wanted.id}@${version}' not found.`);
  return policy;
}

type Loaded = { run: RunArtifact } | { problem: string; corrupted: boolean };
async function load(runId: string): Promise<Loaded> {
  try {
    const run = await getCanonicalRun(runId);
    return run ? { run } : { problem: `Run '${runId}' is not stored.`, corrupted: false };
  } catch (error) {
    if (error instanceof EvidenceCorruptError) return { problem: `The stored evidence of run '${runId}' is damaged.`, corrupted: true };
    throw error;
  }
}

/** Grades runs, one per case where there is a dataset. A case without a usable run counts as not graded. */
function grade(runs: Map<string, RunArtifact>, projectId: string, suite: EvalSuite, dataset: EvalDataset | undefined, persist: boolean): Promise<EvaluationRun> | undefined {
  if (dataset) return evaluateDataset(dataset, suite, async (c) => runs.get(c.case_id) ?? null, { persist, enrichArtifact: persist, projectId });
  const only = runs.get("");
  return only && evaluateRun(only, suite, { persist, enrichArtifact: persist });
}

/** An evaluation of a run that cannot be read: every definition is open. */
const ungraded = (runId: string, suite: EvalSuite): Promise<EvaluationRun> => {
  const evalCase: EvalCase = { case_id: runId, name: runId, input: null, artifact_refs: [], tags: [] };
  return evaluateDataset({ dataset_id: "", name: "", version: 1, cases: [evalCase], created_at: "", content_hash: "" }, suite, async () => null, { persist: false })
    .then(({ dataset_id: _id, dataset_version: _version, ...run }) => ({ ...run, results: run.results.map(({ eval_case_id: _case, dataset_id: _d, dataset_version: _v, ...r }) => r) }));
};

const totals = (runs: RunArtifact[]) => ({
  cost_usd: runs.reduce((sum, r) => sum + (r.observability.total_cost_usd ?? 0), 0),
  duration_ms: runs.reduce((sum, r) => sum + (r.observability.total_duration_ms ?? 0), 0),
});

const countsAsSigned = (replay: ReplayResult, keys: RunnerKey[]): boolean => {
  const { attribution } = replayTrust(replay, keys);
  return attribution.status === "SIGNED" && attribution.key_revoked?.reason !== "COMPROMISED";
};

/** The replays that the policy asks for, and what is missing of them. */
async function requiredReplays(runs: RunArtifact[], policy: RegressionGatePolicy, projectId: string): Promise<{ replays: GateBindings["replays"]; open: GateIssue[] }> {
  if (policy.required_replay === "NONE") return { replays: [], open: [] };
  const keys = await listRunnerKeys(projectId);
  const replays: GateBindings["replays"] = [];
  const open: GateIssue[] = [];
  for (const run of runs) {
    const run_id = run.identity.run_id;
    const matching = (await listReplaysForRun(run_id))
      .filter((r) => r.verification === "VERIFIED" && r.host_execution?.kind === "HOST_REEXECUTED")
      .map((r) => ({ run_id, replay_id: r.replay_id, signed: countsAsSigned(r, keys) }));
    const enough = matching.find((r) => r.signed) ?? (policy.required_replay === "VERIFIED" ? matching[0] : undefined);
    if (enough) {
      replays.push(enough);
      continue;
    }
    const { host_replay } = await assessReplay(run);
    open.push(host_replay !== "UNSUPPORTED"
      ? { code: "MISSING_EVIDENCE", message: `The policy requires a ${policy.required_replay === "SIGNED" ? "signed, matching" : "matching"} host replay of run '${run_id}', and none is stored.` }
      : { code: "UNSUPPORTED_CAPABILITY", message: `The policy requires a host replay of run '${run_id}', and its recording cannot be replayed.` });
  }
  return { replays, open };
}

/** What changed since the baseline was approved. */
function baselineDefects(baseline: RegressionBaseline, runs: Loaded[], suite: EvalSuite, dataset: EvalDataset | undefined): GateIssue[] {
  const id = baseline.baseline_id;
  const defects: GateIssue[] = [];
  for (const loaded of runs) {
    if ("problem" in loaded) defects.push({ code: loaded.corrupted ? "EVIDENCE_CORRUPTED" : "BASELINE_UNUSABLE", message: `Baseline "${id}": ${loaded.problem}` });
  }
  const { inputs } = baseline;
  if (!inputs) {
    if (defects.length === 0) defects.push({ code: "BASELINE_UNUSABLE", message: `Baseline "${id}" was approved without a record of its evidence. Approve a new one.` });
    return defects;
  }
  if (inputs.suite_fingerprint !== suiteFingerprint(suite)) defects.push({ code: "EVIDENCE_CHANGED", message: `The suite is not the one that baseline "${id}" was approved with.` });
  if (dataset && inputs.dataset_fingerprint !== dataset.content_hash) defects.push({ code: "EVIDENCE_CHANGED", message: `The dataset is not the one that baseline "${id}" was approved with.` });
  for (const loaded of runs) {
    if (!("run" in loaded)) continue;
    const approved = inputs.runs.find((r) => r.run_id === loaded.run.identity.run_id);
    if (approved?.evidence_fingerprint !== gradedEvidenceFingerprint(loaded.run)) {
      defects.push({ code: "EVIDENCE_CHANGED", message: `The evidence of baseline run '${loaded.run.identity.run_id}' changed after its approval.` });
    }
  }
  return defects;
}

export async function decideRelease(request: ReleaseGateRequest): Promise<ReleaseDecision> {
  const mayUse = request.mayUse ?? (() => true);
  const persist = request.persist !== false;
  const { baselineId } = request;
  const noBaseline = () => notFound("baseline_not_found", `Regression baseline '${baselineId}' not found.`);
  const first = await getRegressionBaseline(baselineId);
  if (!first || !mayUse(first.project_id)) throw noBaseline();

  const submitted: Array<{ run_id: string; case_id?: string }> =
    "runId" in request.candidate ? [{ run_id: request.candidate.runId }] : request.candidate.caseRuns;
  if (submitted.length === 0) throw new ApiError(400, "no_candidate", "Name at least one candidate run.", true);
  const baselineRunIds = first.inputs?.runs.map((r) => r.run_id) ?? (first.run_id ? [first.run_id] : []);
  const locks = [`baseline:${baselineId}`, ...new Set([...submitted.map((s) => s.run_id), ...baselineRunIds])].map((id) => `run:${id}`);

  return withStoreTransaction(locks, async () => {
    const baseline = await getRegressionBaseline(baselineId);
    if (!baseline) throw noBaseline();
    const suiteName = `${baseline.eval_suite_id}@${baseline.eval_suite_version}`;
    const suite = await getEvalSuite(baseline.eval_suite_id, baseline.eval_suite_version);
    if (!suite) throw notFound("suite_not_found", `EvalSuite '${suiteName}' associated with baseline was not found.`);
    const policy = await resolvePolicy(request.policy);
    const defects: GateIssue[] = [];
    const open: GateIssue[] = [];

    if (suite.definitions.length === 0) open.push({ code: "MISSING_EVIDENCE", message: `EvalSuite '${suiteName}' checks nothing.` });

    // Dataset
    let dataset: EvalDataset | undefined;
    if (baseline.dataset_id) {
      const name = `${baseline.dataset_id}@${baseline.dataset_version ?? "?"}`;
      dataset = (baseline.dataset_version && await getEvalDataset(baseline.dataset_id, baseline.dataset_version)) || undefined;
      const defect = dataset ? datasetDefect(dataset) : `Dataset '${name}' is not stored.`;
      if (defect) defects.push({ code: "DATASET_UNUSABLE", message: defect });
      if (!("caseRuns" in request.candidate)) defects.push({ code: "DATASET_MISMATCH", message: `Baseline "${baselineId}" covers dataset '${name}'. Submit one run per case.` });
    } else if ("caseRuns" in request.candidate) {
      throw new ApiError(400, "baseline_without_dataset", `Baseline '${baselineId}' has no dataset. Submit one candidate_run_id.`, true);
    }
    const caseIds = new Set(dataset?.cases.map((c) => c.case_id));
    if ("caseRuns" in request.candidate) {
      const { caseRuns } = request.candidate;
      if (new Set(caseRuns.map((c) => c.case_id)).size !== caseRuns.length || new Set(caseRuns.map((c) => c.run_id)).size !== caseRuns.length) {
        throw new ApiError(400, "duplicate_case_run", "Every case needs its own run, once.", true);
      }
      const unknown = dataset && caseRuns.find((c) => !caseIds.has(c.case_id));
      if (unknown) throw new ApiError(400, "unknown_case", `Case '${unknown.case_id}' is not in dataset '${dataset!.dataset_id}@${dataset!.version}'.`, true);
    }

    // Candidate runs
    const runs = new Map<string, RunArtifact>();
    const unusable: GateBindings["candidate"]["unusable"] = [];
    for (const { run_id, case_id } of submitted) {
      const loaded = await load(run_id);
      if ("problem" in loaded) {
        if (!loaded.corrupted) throw notFound("run_not_found", `Candidate run '${run_id}' not found.`);
        unusable.push({ run_id, case_id, reason: loaded.problem });
        open.push({ code: "EVIDENCE_CORRUPTED", message: loaded.problem });
        continue;
      }
      // A key of one project learns nothing about runs of another.
      if (!mayUse(loaded.run.identity.project_id)) throw notFound("run_not_found", `Candidate run '${run_id}' not found.`);
      if (loaded.run.identity.project_id !== baseline.project_id) defects.push({ code: "BASELINE_UNUSABLE", message: `Candidate run "${run_id}" belongs to another project than the baseline.` });
      if (!isFinished(loaded.run)) open.push({ code: "UNFINISHED_EXECUTION", message: `Run '${run_id}' has not reported an end.` });
      runs.set(case_id ?? "", loaded.run);
    }
    for (const id of caseIds) {
      if ("caseRuns" in request.candidate && !submitted.some((s) => s.case_id === id)) unusable.push({ case_id: id, reason: "No run was submitted." });
    }
    const candidates = [...runs.values()];

    // Baseline runs
    const approved: Array<{ run_id: string; case_id?: string }> = baseline.inputs?.runs ?? (baseline.run_id ? [{ run_id: baseline.run_id }] : []);
    const baselineLoaded = await Promise.all(approved.map((r) => load(r.run_id)));
    defects.push(...baselineDefects(baseline, baselineLoaded, suite, dataset));
    const baselineRuns = new Map<string, RunArtifact>();
    approved.forEach((r, i) => {
      const loaded = baselineLoaded[i]!;
      if ("run" in loaded) baselineRuns.set(r.case_id ?? "", loaded.run);
    });

    const required = await requiredReplays(candidates, policy, baseline.project_id);
    open.push(...required.open);

    const graded = (set: Map<string, RunArtifact>): GradedRun[] =>
      [...set].map(([case_id, run]) => ({ run_id: run.identity.run_id, ...(case_id ? { case_id } : {}), evidence_fingerprint: gradedEvidenceFingerprint(run) }));
    const bound = {
      project_id: baseline.project_id,
      candidate_ref: request.candidateRef,
      candidate: { runs: graded(runs), unusable },
      baseline: { baseline_id: baselineId, evidence_hash: computeBaselineEvidenceHash(baseline), status: baseline.status, runs: graded(baselineRuns) },
      suite: { suite_id: suite.suite_id, version: suite.version, fingerprint: suiteFingerprint(suite) },
      dataset: dataset && { dataset_id: dataset.dataset_id, version: dataset.version, fingerprint: dataset.content_hash },
      policy: { policy_id: policy.policy_id, version: policy.version, fingerprint: hashPayload(policy) },
      lineage: candidates.flatMap((r) => (r.lineage.parent_run_id
        ? [{ run_id: r.identity.run_id, parent_run_id: r.lineage.parent_run_id, checkpoint_id: r.lineage.fork_checkpoint_id }] : [])),
      replays: required.replays,
    };
    const context = {
      suite_id: request.suite?.id ?? suite.suite_id,
      suite_version: request.suite?.version ?? suite.version,
      dataset_id: request.dataset?.id ?? baseline.dataset_id,
      dataset_version: request.dataset?.version ?? baseline.dataset_version,
    };
    const input_fingerprint = hashPayload({ ...bound, context, issues: [...defects, ...open] });

    if (persist) {
      const before = await findDecision(baselineId, input_fingerprint);
      if (before) return before;
    }

    const single = dataset ? undefined : submitted[0]!;
    const candidateEvalRun = await grade(runs, baseline.project_id, suite, dataset, persist) ?? await ungraded(single!.run_id, suite);
    const baselineEvalRun = await grade(baselineRuns, baseline.project_id, suite, dataset, false);
    const baselineRun = baselineRuns.get("");
    const candidateRun = runs.get("");
    const configs = [...new Set(candidates.map((r) => r.configuration_snapshot?.config_hash ?? "not_recorded"))].sort();

    const decision = await RegressionGateEngine.evaluateGate({
      baseline,
      candidateRunId: submitted[0]!.run_id,
      candidateConfigHash: configs.length === 1 ? configs[0]! : hashPayload(configs),
      candidateContext: { ...context, evaluated_case_ids: [...runs.keys()] },
      baselineCaseIds: dataset ? [...baselineRuns.keys()] : undefined,
      baselineEvalRun,
      candidateEvalRun,
      baselineArtifact: baselineRun,
      candidateArtifact: candidateRun,
      candidateArtifacts: candidates,
      totals: baselineRuns.size > 0 && candidates.length > 0 ? { baseline: totals([...baselineRuns.values()]), candidate: totals(candidates) } : undefined,
      comparison: baselineRun && candidateRun ? await compareRuns(baselineRun, candidateRun) : undefined,
      policy,
      persist,
      defects,
      open,
      bindings: { ...bound, candidate: { ...bound.candidate, ...(dataset || runs.size > 0 ? { evaluation_run_id: candidateEvalRun.evaluation_run_id } : {}) }, input_fingerprint },
    });
    return { ...decision, repeated: false };
  });
}

/** A decision that was made from the same input. An open one is made again: what was missing may be there now. */
async function findDecision(baselineId: string, inputFingerprint: string): Promise<ReleaseDecision | null> {
  const gateResult = (await listRegressionGateResults(baselineId))
    .find((g) => g.bindings?.input_fingerprint === inputFingerprint && GATE_EXIT_CODE[g.status] !== 2);
  if (!gateResult) return null;
  const report = await reportOf(gateResult);
  return report && { gateResult, report, artifact: RegressionGateEngine.buildArtifact(gateResult, report), repeated: true };
}

async function reportOf(gateResult: RegressionGateResult): Promise<RegressionReport | null> {
  const direct = await getRegressionReport(gateResult.gate_id.replace(/^gate_/, "rep_"));
  if (direct?.gate_result.gate_id === gateResult.gate_id) return direct;
  return (await listRegressionReports(gateResult.bindings?.project_id)).find((r) => r.gate_result.gate_id === gateResult.gate_id) ?? null;
}

// ── Whether a stored decision still holds ───────────────────────────────────

export interface DecisionValidity {
  /** Whether everything the decision was made from is still the same. It says nothing about the verdict. */
  current: boolean;
  changes: string[];
}

/** Compares a stored decision with what is stored now. A decision whose input changed must not authorize anything. */
export async function decisionValidity(gate: RegressionGateResult): Promise<DecisionValidity> {
  const { bindings } = gate;
  if (!bindings) return { current: false, changes: ["The decision was stored without a record of its input."] };
  const changes: string[] = [];
  const baseline = await getRegressionBaseline(bindings.baseline.baseline_id);
  if (!baseline) changes.push("The baseline is gone.");
  else if (baseline.status !== "ACTIVE") changes.push(`The baseline is ${baseline.status}.`);
  else if (computeBaselineEvidenceHash(baseline) !== bindings.baseline.evidence_hash) changes.push("The baseline changed.");
  const suite = await getEvalSuite(bindings.suite.suite_id, bindings.suite.version);
  if (!suite || suiteFingerprint(suite) !== bindings.suite.fingerprint) changes.push("The suite changed.");
  if (bindings.dataset) {
    const dataset = await getEvalDataset(bindings.dataset.dataset_id, bindings.dataset.version);
    if (!dataset || datasetDefect(dataset) || dataset.content_hash !== bindings.dataset.fingerprint) changes.push("The dataset changed.");
  }
  for (const [side, runs] of [["Candidate", bindings.candidate.runs], ["Baseline", bindings.baseline.runs]] as const) {
    for (const { run_id, evidence_fingerprint } of runs) {
      const loaded = await load(run_id);
      if ("problem" in loaded) changes.push(loaded.problem);
      else if (gradedEvidenceFingerprint(loaded.run) !== evidence_fingerprint) changes.push(`${side} run '${run_id}' changed.`);
    }
  }
  const keys = bindings.replays.some((r) => r.signed) ? await listRunnerKeys(bindings.project_id) : [];
  for (const { run_id, replay_id, signed } of bindings.replays) {
    const replay = (await listReplaysForRun(run_id)).find((r) => r.replay_id === replay_id);
    if (!replay || replay.verification !== "VERIFIED") changes.push(`Replay '${replay_id}' is gone.`);
    else if (signed && !countsAsSigned(replay, keys)) changes.push(`The signature of replay '${replay_id}' no longer counts.`);
  }
  return { current: changes.length === 0, changes };
}

// ── What a baseline is approved with ────────────────────────────────────────

export interface ApprovalRequest {
  projectId: string;
  runId?: string;
  caseRuns?: CaseRun[];
  suiteId: string;
  suiteVersion: number;
  datasetId?: string;
  datasetVersion?: number;
}

/** Checks that everything a baseline names exists, belongs together and can gate later, and identifies it. */
export async function approvalInputs(request: ApprovalRequest): Promise<{ runId?: string; inputs: EvaluationInputs; configurationHash: string }> {
  const { projectId } = request;
  const suite = await getEvalSuite(request.suiteId, request.suiteVersion);
  if (!suite || (suite.project_id && suite.project_id !== projectId)) throw notFound("suite_not_found", `EvalSuite '${request.suiteId}@${request.suiteVersion}' not found.`);
  if (suite.definitions.length === 0) throw new ApiError(400, "empty_suite", `EvalSuite '${request.suiteId}@${request.suiteVersion}' checks nothing.`, true);
  let dataset: EvalDataset | null = null;
  if (request.datasetId) {
    if (!request.datasetVersion) throw new ApiError(400, "dataset_version_required", "Name the exact dataset_version.", true);
    dataset = await getEvalDataset(request.datasetId, request.datasetVersion);
    if (!dataset || (dataset.project_id && dataset.project_id !== projectId)) throw notFound("dataset_not_found", `Dataset '${request.datasetId}@${request.datasetVersion}' not found.`);
    const defect = datasetDefect(dataset);
    if (defect) throw new ApiError(409, "dataset_not_released", defect, true);
    const covered = new Set(request.caseRuns?.map((c) => c.case_id));
    if (covered.size !== dataset.cases.length || request.caseRuns!.length !== covered.size || dataset.cases.some((c) => !covered.has(c.case_id))
      || new Set(request.caseRuns!.map((c) => c.run_id)).size !== covered.size) {
      throw new ApiError(400, "case_runs_required", `A baseline over '${dataset.dataset_id}@${dataset.version}' needs case_runs with one run for each of its ${dataset.cases.length} case(s).`, true);
    }
  } else if (request.caseRuns) {
    throw new ApiError(400, "dataset_required", "case_runs need a dataset_id and dataset_version.", true);
  }
  // Without a run there is nothing to compare with: such a baseline requires that the candidate passes the suite.
  const named: Array<{ run_id: string; case_id?: string }> = request.caseRuns ?? (request.runId ? [{ run_id: request.runId }] : []);
  const configs = new Set<string>();
  const runs: GradedRun[] = [];
  for (const { run_id, case_id } of named) {
    const run = await getCanonicalRun(run_id);
    if (!run) throw notFound("run_not_found", `Run '${run_id}' not found.`);
    if (run.identity.project_id !== projectId) throw new ApiError(409, "project_mismatch", `Run '${run_id}' does not belong to project '${projectId}'.`, true);
    if (!isFinished(run)) throw new ApiError(409, "run_unfinished", `Run '${run_id}' has not reported an end.`, true);
    configs.add(run.configuration_snapshot?.config_hash ?? "not_recorded");
    runs.push({ run_id, case_id, evidence_fingerprint: gradedEvidenceFingerprint(run) });
  }
  return {
    runId: runs[0]?.run_id,
    configurationHash: configs.size === 0 ? "not_recorded" : configs.size === 1 ? [...configs][0]! : hashPayload([...configs].sort()),
    inputs: { suite_fingerprint: suiteFingerprint(suite), dataset_fingerprint: dataset?.content_hash, runs },
  };
}
