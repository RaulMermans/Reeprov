/**
 * Evaluation Campaign Persistence (stored as experiments, ADR 0012).
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - ExperimentDefinitions
 * - ExperimentTrials
 * - ExperimentResults
 *
 * File layout:
 * .reeprov/experiments/${id}.definition.json
 * .reeprov/experiments/${id}.result.json
 */

import {
  experimentDefinitionSchema,
  experimentResultSchema,
  type ExperimentDefinition,
  type ExperimentResult,
} from "../contracts/experiment";
import { recordCollection } from "@/lib/storage/recordCollection";

const definitions = recordCollection<ExperimentDefinition>({
  dir: ["experiments"],
  suffix: ".definition.json",
  table: "ap_experiments",
  dataColumn: "experiment_data",
  key: ["experiment_id"],
  schema: experimentDefinitionSchema,
  orderBy: "created_at",
  columns: (e) => ({
    experiment_id: e.experiment_id,
    name: e.name,
    hypothesis: e.hypothesis,
    baseline_run_id: e.baseline_run_id,
    eval_suite_id: e.eval_suite_id,
    status: e.status,
    arms_count: e.arms.length,
    repetitions: e.repetitions,
    created_at: e.created_at,
  }),
});

export const saveExperimentDefinition = (definition: ExperimentDefinition): Promise<void> => definitions.save(definition);
export const getExperimentDefinition = (id: string): Promise<ExperimentDefinition | null> => definitions.get({ experiment_id: id });
export const listExperimentDefinitions = (): Promise<ExperimentDefinition[]> => definitions.list();

const results = recordCollection<ExperimentResult>({
  dir: ["experiments"],
  suffix: ".result.json",
  table: "ap_experiment_results",
  dataColumn: "result_data",
  key: ["experiment_id"],
  schema: experimentResultSchema,
  orderBy: "completed_at",
  columns: (r) => ({
    experiment_id: r.experiment_id,
    status: r.status,
    baseline_arm_id: r.baseline_arm_id,
    recommended_candidate: r.recommended_candidate,
    recommendation_basis: r.recommendation_basis,
    trials_executed: r.trial_summaries.length,
    total_cost_usd: r.budget_consumed.cost_usd,
    created_at: r.created_at,
    completed_at: r.completed_at,
  }),
});

export const saveExperimentResult = (result: ExperimentResult): Promise<void> => results.save(result);
export const getExperimentResult = (id: string): Promise<ExperimentResult | null> => results.get({ experiment_id: id });
export const listExperimentResults = (): Promise<ExperimentResult[]> => results.list();

/** Deletes the experiments whose baseline is one of these runs, with their results. */
export async function deleteExperimentsFor(runIds: ReadonlySet<string>): Promise<number> {
  const owned = (await definitions.list()).filter((e) => runIds.has(e.baseline_run_id));
  for (const { experiment_id } of owned) {
    await results.remove({ experiment_id });
    await definitions.remove({ experiment_id });
  }
  return owned.length;
}
