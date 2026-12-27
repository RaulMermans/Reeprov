/**
 * Production Failure -> Permanent Regression Case Curation Engine.
 *
 * Completes the lifecycle:
 * production failure
 * -> reproduce
 * -> diagnose
 * -> human confirms case
 * -> add to versioned regression dataset
 * -> future releases execute it
 * -> regression gate protects behavior
 *
 * Invariants:
 * - Does not auto-curate without explicit user confirmation.
 * - Records durable provenance (source_run_id, incident, curated_by, failure_category).
 */

import { ApiError } from "@/lib/api/apiError";
import { type EvalCase } from "../contracts/evalDefinitions";
import { saveRunAsEvalCase } from "../evals/persistence";
import { getCanonicalRun } from "../capture/persistence";

export interface CurateFailureOptions {
  runId: string;
  datasetId: string;
  datasetVersion?: number;
  caseName: string;
  failureCategory: string;
  sourceIncident?: string;
  curatedBy: string;
  expectedBehavior?: unknown;
  tags?: string[];
}

export class RegressionCaseCuration {
  /**
   * Curates an explicit production failure into a permanent, versioned regression test case.
   */
  static async curateFailureAsRegressionCase(
    options: CurateFailureOptions
  ): Promise<EvalCase & { dataset_id: string; dataset_version: number }> {
    const run = await getCanonicalRun(options.runId);
    if (!run) {
      throw new ApiError(404, "not_found", `Run "${options.runId}" not found.`, true);
    }

    const configHash = run.configuration_snapshot?.config_hash || "unknown_config";

    // Provenance is part of the case, so it is stored with it.
    return saveRunAsEvalCase(options.runId, {
      datasetId: options.datasetId,
      datasetVersion: options.datasetVersion,
      caseName: options.caseName,
      expected: options.expectedBehavior,
      tags: ["regression_case", "curated_production_failure", options.failureCategory, ...(options.tags ?? [])],
      metadata: {
        source_run_id: options.runId,
        source_incident: options.sourceIncident,
        curated_by: options.curatedBy,
        curated_at: new Date().toISOString(),
        failure_category: options.failureCategory,
        original_configuration_hash: configHash,
      },
    });
  }
}
