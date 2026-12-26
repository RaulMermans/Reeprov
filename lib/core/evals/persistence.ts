/**
 * Eval Studio Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - EvalDefinitions (versioned, immutable)
 * - EvalSuites (versioned, immutable)
 * - EvalDatasets & EvalCases (versioned, immutable)
 * - EvaluationRuns (immutable once completed)
 *
 * Directory layout:
 * .reeprov/evals/definitions/
 * .reeprov/evals/suites/
 * .reeprov/evals/datasets/
 * .reeprov/evals/runs/
 */

import {
  evalDefinitionSchema,
  evalSuiteSchema,
  evalDatasetSchema,
  evalCaseSchema,
  evaluationRunSchema,
  type EvalDefinition,
  type EvalSuite,
  type EvalDataset,
  type EvalCase,
  type EvaluationRun,
} from "../contracts/evalDefinitions";
import { ApiError } from "@/lib/api/errors";
import { canonicalJsonStringify } from "../capture/hashing";
import { getCanonicalRun } from "../capture/persistence";
import { fileKey } from "@/lib/storage/fileKey";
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

export const saveEvalDefinition = (definition: EvalDefinition): Promise<void> => definitions.save(definition);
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

/** What a suite measures; names and timestamps do not change a verdict. */
const suiteContent = (suite: EvalSuite) => canonicalJsonStringify({
  definitions: suite.definitions.map(({ created_at: _created, content_hash: _hash, ...definition }) => definition),
  required: suite.required_eval_ids,
  optional: suite.optional_eval_ids,
  policy: suite.pass_policy,
});

/**
 * A suite version is immutable. Baselines and verification records name it by
 * id and version, so changing it in place would change what they proved.
 */
export async function saveEvalSuite(suite: EvalSuite): Promise<void> {
  const parsed = evalSuiteSchema.parse(suite);
  const existing = await getEvalSuite(parsed.suite_id, parsed.version);
  if (existing && suiteContent(existing) !== suiteContent(parsed)) {
    throw new ApiError(409, "suite_version_conflict",
      `EvalSuite '${parsed.suite_id}@${parsed.version}' already exists with other content. Save the change as a new version.`, true);
  }
  await suites.save(parsed);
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
  children: async (sql, d) => {
    for (const c of d.cases) {
      await sql`
        INSERT INTO ap_eval_cases (case_id, dataset_id, dataset_version, name, source_run_id, case_data)
        VALUES (${c.case_id}, ${d.dataset_id}, ${d.version}, ${c.name}, ${c.source_run_id ?? null}, ${sql.json(c as never)})
        ON CONFLICT (case_id, dataset_id, dataset_version) DO UPDATE SET
          name = EXCLUDED.name, source_run_id = EXCLUDED.source_run_id, case_data = EXCLUDED.case_data
      `;
    }
  },
});

export const saveEvalDataset = (dataset: EvalDataset): Promise<void> => datasets.save(dataset);
export const getEvalDataset = (id: string, version = 1): Promise<EvalDataset | null> => datasets.get({ dataset_id: id, version });
export const listEvalDatasets = (): Promise<EvalDataset[]> => datasets.list();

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
  }
): Promise<EvalCase> {
  const artifact = await getCanonicalRun(runId);
  if (!artifact) {
    throw new Error(`Run ${runId} not found; cannot create eval case`);
  }

  const caseId = `case_run_${fileKey(runId)}_${Date.now()}`;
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
    },
  });

  const datasetVersion = options.datasetVersion ?? 1;
  let dataset = await getEvalDataset(options.datasetId, datasetVersion);
  if (!dataset) {
    dataset = {
      dataset_id: options.datasetId,
      name: `Dataset ${options.datasetId}`,
      version: datasetVersion,
      cases: [evalCase],
      created_at: new Date().toISOString(),
      content_hash: "initial",
    };
  } else {
    // Add case and update dataset
    dataset = {
      ...dataset,
      cases: [...dataset.cases.filter((c) => c.case_id !== evalCase.case_id), evalCase],
    };
  }

  await saveEvalDataset(dataset);
  return evalCase;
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
