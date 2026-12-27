/**
 * Safe Two-Phase Project Deletion for Reeprov.
 *
 * 1. previewDeletion(projectId): counts affected runs, evals, baselines, and estimated disk impact.
 * 2. confirmDelete(projectId, confirmationId): needs the exact project id, then cleans up runs, artifacts, checkpoints, and integrations.
 */

import { ApiError } from "@/lib/api/errors";
import { deleteProjectCredentials } from "@/lib/auth/projectCredentials";
import { deleteProjectRunnerKeys, deleteRunChallenges } from "@/lib/core/attestation/registry";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";
import { deleteProjectOrigins } from "./portability/imports";
import { ProjectStore } from "./projectStore";
import { getRunStore } from "@/lib/db/getStores";
import {
  deleteGateResultsForBaseline,
  deleteProjectBaselines,
  deleteProjectRegressionReports,
  listRegressionBaselines,
} from "@/lib/core/regression/persistence";
import { deleteEvaluationRunsFor, deleteProjectEvalAssets, listEvaluationRuns } from "@/lib/core/evals/persistence";
import { deleteProjectCapabilities } from "@/lib/core/capability/persistence";
import { deleteComparisonsFor } from "@/lib/core/comparison/persistence";
import { deleteExperimentsFor } from "@/lib/core/experiment/persistence";
import { deleteIntelligenceForRun } from "@/lib/core/intelligence/persistence";
import { deleteProjectInvestigations } from "@/lib/core/investigation/persistence";
import { deleteProjectPolicyEvidence } from "@/lib/core/policyDrift/persistence";
import { deleteProjectReleases } from "@/lib/core/releases/persistence";
import { deleteReplaysForRun } from "@/lib/core/replay/persistence";

const RUNS_PER_TRANSACTION = 500;

const runIdsOf = async (projectId: string): Promise<string[]> =>
  (await getRunStore().listRuns({ projectId })).map((run) => run.run_id);

async function deleteRunsWithEvidence(ids: string[]): Promise<number> {
  // All locks first, in one order: a writer that holds one run and waits for the payload store must not wait for us.
  return withStoreTransaction(ids.map((id) => `run:${id}`), async () => {
    const runIds = new Set(ids);
    await deleteEvaluationRunsFor(runIds);
    await deleteComparisonsFor(runIds);
    await deleteExperimentsFor(runIds);
    for (const runId of ids) {
      await deleteReplaysForRun(runId);
      await deleteRunChallenges(runId);
      await deleteIntelligenceForRun(runId);
      await getRunStore().deleteRun(runId);
    }
    return ids.length;
  });
}

export interface DeletionPreview {
  projectId: string;
  projectName: string;
  runsCount: number;
  evalRunsCount: number;
  baselinesCount: number;
  estimatedDiskKb: number;
  confirmationRequired: string;
}

export class ProjectDeletionManager {
  /**
   * Previews the impact of deleting a project.
   */
  static async previewDeletion(projectId: string): Promise<DeletionPreview> {
    const project = await ProjectStore.getProject(projectId);
    if (!project) {
      throw new Error(`Project '${projectId}' not found.`);
    }

    const runIds = new Set((await getRunStore().listRuns({ projectId })).map((run) => run.run_id));
    const runsCount = runIds.size;
    const evalRunsCount = (await listEvaluationRuns()).filter((e) => e.target_run_ids.some((id) => runIds.has(id))).length;
    const baselinesCount = (await listRegressionBaselines(projectId)).length;

    const estimatedDiskKb = Math.max(12, runsCount * 45 + evalRunsCount * 15 + baselinesCount * 10);

    return {
      projectId: project.id,
      projectName: project.name,
      runsCount,
      evalRunsCount,
      baselinesCount,
      estimatedDiskKb,
      confirmationRequired: project.id,
    };
  }

  /**
   * Confirms and executes safe deletion of the project and associated data.
   */
  static async confirmDelete(
    projectId: string,
    confirmationInput: string
  ): Promise<{ success: boolean; deletedRunsCount: number }> {
    const project = await ProjectStore.getProject(projectId);
    if (!project) {
      throw new ApiError(404, "project_not_found", `Project '${projectId}' not found.`, true);
    }

    // The id, not the name: two projects can share a name.
    if (confirmationInput !== project.id) {
      throw new ApiError(
        400,
        confirmationInput ? "confirmation_mismatch" : "confirmation_required",
        `Confirmation mismatch. Repeat the project id '${project.id}' in ?confirmation= to delete it and all its evidence.`,
        true
      );
    }

    let deletedRunsCount = 0;
    // A very large project goes in parts, so that no transaction needs more
    // locks than PostgreSQL has. Each part is whole, and the project goes last.
    while ((await runIdsOf(project.id)).length > RUNS_PER_TRANSACTION) {
      deletedRunsCount += await withStoreTransaction([`project:${project.id}`], async () =>
        deleteRunsWithEvidence((await runIdsOf(project.id)).slice(0, RUNS_PER_TRANSACTION)));
    }

    // Everything else is one change. No run can start while the project is
    // locked, and an interrupted deletion leaves all of it.
    const deleted = await withStoreTransaction([`project:${project.id}`], async () => {
      for (const { baseline_id } of await listRegressionBaselines(project.id)) await deleteGateResultsForBaseline(baseline_id);
      await deleteProjectRegressionReports(project.id);
      await deleteProjectBaselines(project.id);
      await deleteProjectEvalAssets(project.id);
      await deleteProjectInvestigations(project.id);
      await deleteProjectCapabilities(project.id);
      await deleteProjectPolicyEvidence(project.id);
      await deleteProjectReleases(project.id);
      await deleteProjectCredentials(project.id);
      await deleteProjectRunnerKeys(project.id);
      await deleteProjectOrigins(project.id);
      deletedRunsCount += await deleteRunsWithEvidence(await runIdsOf(project.id));
      return ProjectStore.deleteProject(project.id);
    });
    return { success: deleted, deletedRunsCount };
  }
}
