/**
 * Run Comparison Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for canonical RunComparison
 * artifacts and their associated divergences.
 *
 * Comparisons are persisted independently as derived artifacts;
 * Run A and Run B are strictly immutable.
 */

import { runComparisonSchema, type RunComparison } from "../contracts/comparison";
import { recordCollection } from "@/lib/storage/recordCollection";

const comparisons = recordCollection<RunComparison>({
  dir: ["comparisons"],
  table: "ap_run_comparisons",
  dataColumn: "comparison_data",
  key: ["comparison_id"],
  schema: runComparisonSchema,
  orderBy: "created_at",
  columns: (c) => ({
    comparison_id: c.comparison_id,
    baseline_run_id: c.baseline_run_id,
    candidate_run_id: c.candidate_run_id,
    project_id: c.project_id,
    relationship: c.relationship,
    verdict: c.verdict,
    schema_version: c.schema_version,
    created_at: c.created_at,
  }),
});

/** Saves a canonical RunComparison artifact. */
export const saveRunComparison = (comparison: RunComparison): Promise<void> => comparisons.save(comparison);
export const getRunComparison = (id: string): Promise<RunComparison | null> => comparisons.get({ comparison_id: id });
/** Deletes the comparisons that involve any of these runs. */
export const deleteComparisonsFor = (runIds: ReadonlySet<string>): Promise<number> =>
  comparisons.removeWhere({}, (c) => runIds.has(c.baseline_run_id) || runIds.has(c.candidate_run_id));

/** Lists RunComparison artifacts, newest first; filters combine. */
export const listRunComparisons = (filter?: {
  baseline_run_id?: string;
  candidate_run_id?: string;
  project_id?: string;
}): Promise<RunComparison[]> => comparisons.list(filter);
