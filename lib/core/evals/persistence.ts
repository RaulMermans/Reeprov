/**
 * Evaluation Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - EvalDefinitions (templates; suites hold their own copy)
 * - EvalSuites (a version is immutable)
 * - EvalDatasets & EvalCases (a released version is immutable, a draft is not)
 * - EvaluationRuns (immutable once completed)
 *
 * Directory layout:
 * .reeprov/evals/definitions/
 * .reeprov/evals/suites/
 * .reeprov/evals/datasets/
 * .reeprov/evals/runs/
 */

import { randomUUID } from "node:crypto";
import {
  evalDefinitionSchema,
  evalSuiteSchema,
  evalDatasetSchema,
  evalCaseSchema,
  evaluationRunSchema,
  computeEvalDatasetHash,
  computeEvalDefinitionHash,
  suiteFingerprint,
  type EvalDefinition,
  type EvalSuite,
  type EvalDataset,
  type EvalCase,
  type EvaluationRun,
} from "../contracts/evalDefinitions";
import { ApiError } from "@/lib/api/errors";
import { getCanonicalRun } from "../capture/persistence";
import { fileKey } from "@/lib/storage/fileKey";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";
import { recordCollection, wholeNumber } from "@/lib/storage/recordCollection";

// ── 1. Eval Definitions ──────────────────────────────────────────────────────

const definitions = recordCollection<EvalDefinition>({
  dir: ["evals", "definitions"],
  table: "ap_eval_definitions",
  dataColumn: "definition_data",
  key: ["eval_definition_id", "version"],
  schema: evalDefinitionSchema,
  orderBy: "created_at",
  fileId: (c) => `${c["eval_definition_id"]}@${c["version"]}`,
  columns: (d) => ({
    eval_definition_id: d.eval_definition_id,
    version: d.version,
    name: d.name,
    family: d.family,
    target_scope: d.target_scope,
    grader_type: d.grader_type,
    severity: d.severity,
    required: d.required,
    content_hash: d.content_hash,
    created_at: d.created_at,
  }),
});

/** Suites hold their own copy of a definition, so a stored one is a template, not evidence. */
export async function saveEvalDefinition(definition: EvalDefinition): Promise<EvalDefinition> {
  const stored = { ...definition, content_hash: computeEvalDefinitionHash(definition) };
  await definitions.save(stored);
  return stored;
}
export const getEvalDefinition = (id: string, version = 1): Promise<EvalDefinition | null> =>
  definitions.get({ eval_definition_id: id, version });
export const listEvalDefinitions = (): Promise<EvalDefinition[]> => definitions.list();

// ── 2. Eval Suites ──────────────────────────────────────────────────────────

const suites = recordCollection<EvalSuite>({
  dir: ["evals", "suites"],
  table: "ap_eval_suites",
  dataColumn: "suite_data",
  key: ["suite_id", "version"],
  schema: evalSuiteSchema,
  orderBy: "created_at",
  fileId: (c) => `${c["suite_id"]}@${c["version"]}`,
  columns: (s) => ({
    suite_id: s.suite_id, version: s.version, name: s.name, content_hash: s.content_hash, created_at: s.created_at,
  }),
});

/**
 * A suite version is immutable. Baselines and verification records name it by
 * id and version, so changing it in place would change what they proved.
 */
export async function saveEvalSuite(suite: EvalSuite): Promise<EvalSuite> {
  const parsed = evalSuiteSchema.parse(suite);
  if (new Set(parsed.definitions.map((d) => d.eval_definition_id)).size !== parsed.definitions.length) {
    throw new ApiError(400, "duplicate_definition_id", "Every definition of a suite needs its own eval_definition_id.", true);
  }
  parsed.content_hash = suiteFingerprint(parsed);
  return suites.change([`${parsed.suite_id}@${parsed.version}`], async () => {
    const existing = await getEvalSuite(parsed.suite_id, parsed.version);
    if (existing && (suiteFingerprint(existing) !== parsed.content_hash || existing.project_id !== parsed.project_id)) {
      throw new ApiError(409, "suite_version_conflict",
        `EvalSuite '${parsed.suite_id}@${parsed.version}' already exists with other content. Save the change as a new version.`, true);
    }
    if (existing) return { ...existing, content_hash: parsed.content_hash };
    await suites.save(parsed);
    return parsed;
  });
}
export const getEvalSuite = (id: string, version = 1): Promise<EvalSuite | null> => suites.get({ suite_id: id, version });
export const listEvalSuites = (): Promise<EvalSuite[]> => suites.list();

// ── 3. Eval Datasets & Cases ────────────────────────────────────────────────

const datasets = recordCollection<EvalDataset>({
  dir: ["evals", "datasets"],
  table: "ap_eval_datasets",
  dataColumn: "dataset_data",
  key: ["dataset_id", "version"],
  schema: evalDatasetSchema,
  orderBy: "created_at",
  fileId: (c) => `${c["dataset_id"]}@${c["version"]}`,
  columns: (d) => ({
    dataset_id: d.dataset_id, version: d.version, name: d.name, content_hash: d.content_hash,
    case_count: d.cases.length, created_at: d.created_at,
  }),
});

const datasetName = (id: string, version: number) => `Dataset '${id}@${version}'`;
/** Serializes every change to any version of one dataset, so that two callers cannot take the same number. */
const changeDataset = <T>(id: string, fn: () => Promise<T>): Promise<T> => withStoreTransaction([`dataset:${id}`], fn);

export const getEvalDataset = (id: string, version = 1): Promise<EvalDataset | null> => datasets.get({ dataset_id: id, version });
export const listEvalDatasets = (): Promise<EvalDataset[]> => datasets.list();
/** Every version of one dataset, newest first. */
export const listDatasetVersions = async (id: string): Promise<EvalDataset[]> =>
  (await datasets.list()).filter((d) => d.dataset_id === id).sort((a, b) => b.version - a.version);
/** Drafts and shared or historical datasets stay; a project's own go with it. */
export const deleteProjectEvalAssets = async (projectId: string): Promise<void> => {
  await datasets.removeWhere({}, (d) => d.project_id === projectId);
  await suites.removeWhere({}, (s) => s.project_id === projectId);
  await evaluationRuns.removeWhere({}, (e) => e.project_id === projectId);
};

export type DatasetInput = Pick<EvalDataset, "dataset_id" | "cases"> & Partial<Pick<EvalDataset, "name" | "description" | "source" | "project_id" | "version" | "state" | "created_at" | "based_on_version">>;

/**
 * Stores a dataset version. A released version is never changed: the same
 * content again returns it, other content is refused. Without a version, new
 * content becomes the next one.
 */
export async function saveEvalDataset(input: DatasetInput): Promise<EvalDataset> {
  const cases = input.cases.map((c) => evalCaseSchema.parse(c));
  const ids = new Set(cases.map((c) => c.case_id));
  if (ids.size !== cases.length) throw new ApiError(400, "duplicate_case_id", "Every case of a dataset version needs its own case_id.", true);
  const content_hash = computeEvalDatasetHash({ cases });
  const state = input.state ?? "RELEASED";
  if (state === "RELEASED" && cases.length === 0) throw new ApiError(400, "empty_dataset", "A dataset without cases cannot be released.", true);

  return changeDataset(input.dataset_id, async () => {
    const versions = await listDatasetVersions(input.dataset_id);
    const latest = versions[0];
    if (latest && latest.project_id !== input.project_id) {
      throw new ApiError(409, "dataset_owner_conflict", `Dataset '${input.dataset_id}' exists for another owner. Use another dataset_id.`, true);
    }
    if (input.version === undefined && latest?.state === state && latest.content_hash === content_hash) return latest;
    const version = input.version ?? (latest?.state === "DRAFT" ? latest.version : (latest?.version ?? 0) + 1);
    const existing = await getEvalDataset(input.dataset_id, version);
    if (existing && existing.state !== "DRAFT") {
      if (computeEvalDatasetHash(existing) !== content_hash || state === "DRAFT") {
        throw new ApiError(409, "dataset_version_conflict",
          `${datasetName(input.dataset_id, version)} already exists and cannot change. Save the change as a new version.`, true);
      }
      if (existing.state === "RELEASED") return existing;
    } else if (!existing && latest && version < latest.version) {
      throw new ApiError(409, "dataset_version_order", `${datasetName(input.dataset_id, version)} was never stored, and version ${latest.version} exists. Use a higher version.`, true);
    }
    const now = new Date().toISOString();
    const dataset = evalDatasetSchema.parse({
      ...existing,
      dataset_id: input.dataset_id, version, cases, content_hash, state,
      name: input.name ?? existing?.name ?? latest?.name ?? input.dataset_id,
      description: input.description ?? existing?.description,
      source: input.source ?? existing?.source,
      project_id: input.project_id,
      created_at: existing?.created_at ?? input.created_at ?? now,
      released_at: state === "RELEASED" ? now : undefined,
      based_on_version: existing?.based_on_version ?? input.based_on_version,
    });
    await datasets.save(dataset);
    return dataset;
  });
}

/** Makes a draft, or a version from before versions were immutable, permanent as it is now. */
export async function releaseEvalDataset(id: string, version: number): Promise<EvalDataset> {
  return changeDataset(id, async () => {
    const dataset = await getEvalDataset(id, version);
    if (!dataset) throw new ApiError(404, "dataset_not_found", `${datasetName(id, version)} not found.`, true);
    return saveEvalDataset({ ...dataset, state: "RELEASED" });
  });
}

/** Why this dataset version cannot support a release decision, if it cannot. */
export function datasetDefect(dataset: EvalDataset): string | undefined {
  const name = datasetName(dataset.dataset_id, dataset.version);
  if (dataset.state === "DRAFT") return `${name} is a draft. Release it first.`;
  if (dataset.state === undefined) return `${name} was stored before versions were immutable. Release it, then approve a new baseline.`;
  if (computeEvalDatasetHash(dataset) !== dataset.content_hash) return `${name} is not what was released.`;
  return undefined;
}

export async function getEvalCase(
  datasetId: string,
  caseId: string,
  version: number = 1
): Promise<EvalCase | null> {
  const dataset = await getEvalDataset(datasetId, version);
  if (!dataset) return null;
  return dataset.cases.find((c) => c.case_id === caseId) ?? null;
}

/**
 * Curates a production failure or historical run into an explicit, reproducible EvalCase.
 * Does not curate automatically; requires explicit user action.
 */
export async function saveRunAsEvalCase(
  runId: string,
  options: {
    datasetId: string;
    datasetVersion?: number;
    caseName: string;
    checkpointId?: string;
    expected?: unknown;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }
): Promise<EvalCase & { dataset_id: string; dataset_version: number }> {
  const artifact = await getCanonicalRun(runId);
  if (!artifact) {
    throw new ApiError(404, "not_found", `Run "${runId}" not found.`, true);
  }

  const caseId = `case_run_${fileKey(runId)}_${randomUUID().slice(0, 8)}`;
  const evalCase: EvalCase = evalCaseSchema.parse({
    case_id: caseId,
    name: options.caseName,
    input: artifact.trajectory[0]?.input_summary ?? { run_id: runId },
    expected: options.expected ?? artifact.evidence?.final_outcome?.payload,
    source_run_id: runId,
    source_checkpoint_id: options.checkpointId,
    artifact_refs: artifact.artifacts.map((a) => a.uri ?? a.artifact_id),
    tags: options.tags ?? ["production_regression", "curated"],
    metadata: {
      workflow_id: artifact.identity.workflow_id,
      original_outcome: artifact.evidence?.final_outcome?.status,
      ...options.metadata,
    },
  });

  // Cases are collected in a draft. A version that is released, or was used
  // before versions were immutable, stays as it is and the draft starts from it.
  return changeDataset(options.datasetId, async () => {
    const [latest] = await listDatasetVersions(options.datasetId);
    if (latest?.project_id && latest.project_id !== artifact.identity.project_id) {
      throw new ApiError(409, "project_mismatch", `Dataset '${options.datasetId}' belongs to another project than run '${runId}'.`, true);
    }
    const next = latest ? (latest.state === "DRAFT" ? latest.version : latest.version + 1) : (options.datasetVersion ?? 1);
    if (latest && options.datasetVersion !== undefined && options.datasetVersion !== next) {
      throw new ApiError(409, "dataset_version_conflict",
        `${datasetName(options.datasetId, options.datasetVersion)} takes no more cases. Omit the version to add to the draft of version ${next}.`, true);
    }
    const draft = await saveEvalDataset({
      ...(latest?.state === "DRAFT" ? latest : {}),
      dataset_id: options.datasetId,
      name: latest?.name ?? `Dataset ${options.datasetId}`,
      project_id: latest?.project_id,
      version: next,
      state: "DRAFT",
      cases: [...(latest?.cases ?? []), evalCase],
      based_on_version: latest?.state === "DRAFT" ? latest.based_on_version : latest?.version,
    });
    return { ...evalCase, dataset_id: draft.dataset_id, dataset_version: draft.version };
  });
}

// ── 4. Evaluation Runs ──────────────────────────────────────────────────────

const evaluationRuns = recordCollection<EvaluationRun>({
  dir: ["evals", "runs"],
  table: "ap_evaluation_runs",
  dataColumn: "run_data",
  key: ["evaluation_run_id"],
  schema: evaluationRunSchema,
  orderBy: "started_at",
  columns: (r) => ({
    evaluation_run_id: r.evaluation_run_id,
    suite_id: r.suite_id,
    suite_version: r.suite_version,
    dataset_id: r.dataset_id,
    dataset_version: r.dataset_version,
    status: r.status,
    started_at: r.started_at,
    completed_at: r.completed_at,
    verdict: r.summary.suite_verdict,
    pass_rate: r.summary.pass_rate,
    total_evals: r.summary.total,
    cost_usd: r.cost_usd,
    duration_ms: wholeNumber(r.duration_ms),
  }),
});

export const saveEvaluationRun = (run: EvaluationRun): Promise<void> => evaluationRuns.save(run);
export const getEvaluationRun = (id: string): Promise<EvaluationRun | null> => evaluationRuns.get({ evaluation_run_id: id });
export const listEvaluationRuns = (): Promise<EvaluationRun[]> => evaluationRuns.list();
/** Deletes the evaluations that graded any of these runs. */
export const deleteEvaluationRunsFor = (runIds: ReadonlySet<string>): Promise<number> =>
  evaluationRuns.removeWhere({}, (run) => run.target_run_ids.some((id) => runIds.has(id)));
