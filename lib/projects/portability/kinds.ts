/**
 * What a project archive holds, which of a store's records belong to a
 * project, and what each record refers to. Export and import use the same
 * rules, so an archive cannot bring in anything that an export would not have
 * taken out.
 *
 * `projectDelete.ts` is the other list of a project's data. A new kind of
 * record belongs in both; tests/s34 compares them.
 */

import "@/lib/core/attestation/registry";
import "@/lib/core/capability/persistence";
import "@/lib/core/comparison/persistence";
import "@/lib/core/evals/persistence";
import "@/lib/core/experiment/persistence";
import "@/lib/core/intelligence/persistence";
import "@/lib/core/investigation/persistence";
import "@/lib/core/policyDrift/persistence";
import "@/lib/core/regression/persistence";
import "@/lib/core/releases/persistence";
import "@/lib/core/replay/persistence";
import { DEFAULT_GATE_POLICY } from "@/lib/core/regression/releaseGate";
import type { RunnerKey } from "@/lib/core/attestation/registry";
import { contentHashesIn } from "@/lib/core/capture/contentStore";
import type { CapabilityDriftReport, CapabilitySnapshot } from "@/lib/core/contracts/capability";
import type { RunComparison } from "@/lib/core/contracts/comparison";
import type { EvalDataset, EvalSuite, EvaluationRun } from "@/lib/core/contracts/evalDefinitions";
import type { ExperimentDefinition, ExperimentResult } from "@/lib/core/contracts/experiment";
import type { Investigation } from "@/lib/core/contracts/investigation";
import type { PolicyBehaviorSnapshot, PolicyDriftReport } from "@/lib/core/contracts/policyDrift";
import type { RegressionBaseline, RegressionGatePolicy, RegressionGateResult, RegressionReport } from "@/lib/core/contracts/regression";
import type { ReleaseEvidenceSnapshot } from "@/lib/core/contracts/releaseEvidence";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import type { ReplayResult } from "@/lib/core/replay/contracts";
import type { SavedRun } from "@/lib/runs/runTypes";
import { collections, type AnyCollection } from "@/lib/storage/recordCollection";
import type { EntryKey } from "./format";

/** A run has two stored forms: what was received, and the canonical record. Runs of early releases lack the latter. */
export interface ArchivedRun { saved: SavedRun; canonical: RunArtifact | null }
export interface ArchivedPayload { content: string }

interface Kinds {
  runner_key: RunnerKey;
  eval_suite: EvalSuite;
  eval_dataset: EvalDataset;
  gate_policy: RegressionGatePolicy;
  evaluation_run: EvaluationRun;
  baseline: RegressionBaseline;
  gate_result: RegressionGateResult;
  regression_report: RegressionReport;
  replay: { plan?: unknown; result: ReplayResult };
  comparison: RunComparison;
  campaign: ExperimentDefinition;
  campaign_result: ExperimentResult;
  investigation: Investigation;
  capability_snapshot: CapabilitySnapshot;
  capability_drift: CapabilityDriftReport;
  policy_snapshot: PolicyBehaviorSnapshot;
  policy_drift: PolicyDriftReport;
  release: ReleaseEvidenceSnapshot;
  context_report: { run_id: string };
  memory_report: { run_id: string };
}
export type RecordKind = keyof Kinds;

const TABLES: Record<RecordKind, string> = {
  runner_key: "runner_keys",
  eval_suite: "eval_suites",
  eval_dataset: "eval_datasets",
  gate_policy: "regression_gate_policies",
  evaluation_run: "evaluation_runs",
  baseline: "regression_baselines",
  gate_result: "regression_gate_results",
  regression_report: "regression_reports",
  replay: "replay_runs",
  comparison: "run_comparisons",
  campaign: "experiments",
  campaign_result: "experiment_results",
  investigation: "investigations",
  capability_snapshot: "capability_snapshots",
  capability_drift: "capability_drift_reports",
  policy_snapshot: "policy_snapshots",
  policy_drift: "policy_drift_reports",
  release: "release_evidence",
  context_report: "context_intelligence_reports",
  memory_report: "memory_intelligence_reports",
};
export const RECORD_KINDS = Object.keys(TABLES) as RecordKind[];

export function collectionOf(kind: RecordKind): AnyCollection {
  const found = collections.find((c) => c.name === TABLES[kind]);
  if (!found) throw new Error(`No collection for ${kind}.`);
  return found;
}

/** Collections that an archive leaves out on purpose. */
export const NOT_ARCHIVED: Record<string, string> = {
  project_credentials: "credentials are issued by the owner of each server",
  result_challenges: "one-time values of one server",
  eval_definitions: "templates of the whole store; a suite holds its own copy",
  project_imports: "carried as the archive's origins",
};

export type Records = { [K in RecordKind]: Map<string, Kinds[K]> };
export const noRecords = (): Records => Object.fromEntries(RECORD_KINDS.map((kind) => [kind, new Map()])) as unknown as Records;

const suiteRef = (id: string, version: number): EntryKey => ({ kind: "eval_suite", id: `${id}@${version}` });
const datasetRef = (id: string | undefined, version: number | undefined): EntryKey[] => (id && version ? [{ kind: "eval_dataset", id: `${id}@${version}` }] : []);
const runRef = (id: string | undefined): EntryKey[] => (id ? [{ kind: "run", id }] : []);
const ref = (kind: RecordKind, id: string | undefined): EntryKey[] => (id ? [{ kind, id }] : []);
const policyRef = (id: string, version: number): EntryKey => ({ kind: "gate_policy", id: `${id}@v${version}` });

const REFERENCES: { [K in RecordKind]: (record: Kinds[K]) => EntryKey[] } = {
  runner_key: () => [],
  eval_suite: () => [],
  eval_dataset: (d) => d.cases.flatMap((c) => runRef(c.source_run_id)),
  gate_policy: () => [],
  evaluation_run: (e) => [...e.target_run_ids.flatMap(runRef), suiteRef(e.suite_id, e.suite_version), ...datasetRef(e.dataset_id, e.dataset_version)],
  baseline: (b) => [
    suiteRef(b.eval_suite_id, b.eval_suite_version), ...datasetRef(b.dataset_id, b.dataset_version),
    ...runRef(b.run_id), ...(b.inputs?.runs ?? []).flatMap((r) => runRef(r.run_id)),
  ],
  gate_result: (g) => [
    ...ref("baseline", g.baseline_id), policyRef(g.policy_id, g.policy_version),
    ...(g.bindings ? [
      ...ref("evaluation_run", g.bindings.candidate.evaluation_run_id),
      ...[...g.bindings.candidate.runs, ...g.bindings.baseline.runs].flatMap((r) => runRef(r.run_id)),
      suiteRef(g.bindings.suite.suite_id, g.bindings.suite.version),
      ...datasetRef(g.bindings.dataset?.dataset_id, g.bindings.dataset?.version),
      ...g.bindings.replays.flatMap((r) => ref("replay", r.replay_id)),
    ] : runRef(g.candidate_run_id)),
  ],
  regression_report: (r) => [...ref("baseline", r.baseline.baseline_id), ...ref("gate_result", r.gate_result.gate_id)],
  replay: (r) => runRef(r.result.source_run_id),
  comparison: (c) => [...runRef(c.baseline_run_id), ...runRef(c.candidate_run_id)],
  campaign: (c) => [...runRef(c.baseline_run_id)],
  campaign_result: (r) => ref("campaign", r.experiment_id),
  investigation: (i) => [...runRef(i.baselineRunId), ...i.evidence.flatMap((e) => runRef(e.runId))],
  capability_snapshot: (s) => [suiteRef(s.suite_id, s.suite_version), ...datasetRef(s.dataset_id, s.dataset_version), ...s.evaluation_run_ids.flatMap((id) => ref("evaluation_run", id))],
  capability_drift: (d) => [...ref("capability_snapshot", d.baseline_snapshot_id), ...ref("capability_snapshot", d.candidate_snapshot_id)],
  policy_snapshot: (s) => runRef(s.run_id),
  policy_drift: (d) => [...ref("policy_snapshot", d.baseline_snapshot_id), ...ref("policy_snapshot", d.candidate_snapshot_id)],
  release: (r) => [
    ...ref("capability_snapshot", r.capability_snapshot_id), ...ref("policy_snapshot", r.policy_snapshot_id),
    ...ref("gate_result", r.regression_gate_result_id), suiteRef(r.eval_suite_id, r.eval_suite_version),
  ],
  context_report: (r) => runRef(r.run_id),
  memory_report: (r) => runRef(r.run_id),
};

export const payloadsOf = (run: ArchivedRun): string[] => (run.canonical ? contentHashesIn(JSON.stringify(run.canonical)) : []);

const runReferences = (run: ArchivedRun): EntryKey[] => [
  ...runRef(run.canonical?.lineage?.parent_run_id),
  ...payloadsOf(run).map((id) => ({ kind: "payload", id })),
];

/** The built-in policy is part of every release and stored only when somebody saved it. */
const isBuiltIn = (to: EntryKey) => to.kind === "gate_policy" && to.id === `${DEFAULT_GATE_POLICY.policy_id}@v${DEFAULT_GATE_POLICY.version}`;

/** References to records that are not among the given ones, each once, in a fixed order. */
export function missingReferences(records: Records, runs: ReadonlyMap<string, ArchivedRun>, payloads: { has: (hash: string) => boolean }): Array<{ from: EntryKey; to: EntryKey }> {
  const has = (to: EntryKey) => (to.kind === "run" ? runs.has(to.id) : to.kind === "payload" ? payloads.has(to.id) : records[to.kind as RecordKind].has(to.id));
  const missing = new Map<string, { from: EntryKey; to: EntryKey }>();
  const check = (from: EntryKey, references: EntryKey[]) => {
    for (const to of references) if (!has(to) && !isBuiltIn(to)) missing.set([from.kind, from.id, to.kind, to.id].join("\n"), { from, to });
  };
  for (const [id, run] of runs) check({ kind: "run", id }, runReferences(run));
  for (const kind of RECORD_KINDS) for (const [id, record] of records[kind]) check({ kind, id }, (REFERENCES[kind] as (r: unknown) => EntryKey[])(record));
  return [...missing.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, value]) => value);
}

/**
 * The records of one project. A record that names a project belongs to that
 * one. One that names none belongs with the runs that it is about. Suites,
 * datasets and policies without an owner are shared: those that the project's
 * records use go with it.
 */
export function selectProject(projectId: string, all: Records, runs: { has: (runId: string) => boolean }): Records {
  const chosen = noRecords();
  const take = <K extends RecordKind>(kind: K, belongs: (record: Kinds[K]) => boolean) => {
    for (const [id, record] of all[kind] as Map<string, Kinds[K]>) if (belongs(record)) (chosen[kind] as Map<string, Kinds[K]>).set(id, record);
  };
  const ours = (owner: string | undefined, runIds: Array<string | undefined>) => (owner === undefined ? runIds.some((id) => id !== undefined && runs.has(id)) : owner === projectId);

  take("runner_key", (k) => k.project_id === projectId);
  take("baseline", (b) => b.project_id === projectId);
  take("evaluation_run", (e) => ours(e.project_id, e.target_run_ids));
  take("gate_result", (g) => (g.bindings ? g.bindings.project_id === projectId : chosen.baseline.has(g.baseline_id)));
  take("regression_report", (r) => r.project_id === projectId);
  take("replay", (r) => runs.has(r.result.source_run_id));
  take("comparison", (c) => ours(c.project_id, [c.baseline_run_id, c.candidate_run_id]));
  take("campaign", (c) => runs.has(c.baseline_run_id));
  take("campaign_result", (r) => chosen.campaign.has(r.experiment_id));
  take("investigation", (i) => i.projectId === projectId);
  take("capability_snapshot", (s) => s.project_id === projectId);
  take("capability_drift", (d) => chosen.capability_snapshot.has(d.baseline_snapshot_id) || chosen.capability_snapshot.has(d.candidate_snapshot_id));
  take("policy_snapshot", (s) => s.project_id === projectId);
  take("policy_drift", (d) => chosen.policy_snapshot.has(d.baseline_snapshot_id) || chosen.policy_snapshot.has(d.candidate_snapshot_id));
  take("release", (r) => r.project_id === projectId);
  take("context_report", (r) => runs.has(r.run_id));
  take("memory_report", (r) => runs.has(r.run_id));

  const used = new Set(RECORD_KINDS.flatMap((kind) => [...chosen[kind].values()].flatMap((r) => (REFERENCES[kind] as (x: unknown) => EntryKey[])(r)).map((to) => `${to.kind}\n${to.id}`)));
  // A campaign without a dataset names its suite without a version.
  const campaignSuites = new Set([...chosen.campaign.values()].map((c) => c.eval_suite_id));
  const campaignDatasets = new Set([...chosen.campaign.values()].map((c) => c.dataset_id));
  take("eval_suite", (s) => s.project_id === projectId || (s.project_id === undefined && (used.has(`eval_suite\n${s.suite_id}@${s.version}`) || campaignSuites.has(s.suite_id))));
  take("eval_dataset", (d) => d.project_id === projectId || (d.project_id === undefined && (used.has(`eval_dataset\n${d.dataset_id}@${d.version}`) || campaignDatasets.has(d.dataset_id))));
  take("gate_policy", (p) => used.has(`gate_policy\n${p.policy_id}@v${p.version}`));
  return chosen;
}
