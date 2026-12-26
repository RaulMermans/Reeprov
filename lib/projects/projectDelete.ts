/**
 * Safe Two-Phase Project Deletion for Reeprov.
 *
 * 1. previewDeletion(projectId): counts affected runs, evals, baselines, and estimated disk impact.
 * 2. confirmDelete(projectId, confirmationId): cleans up runs, artifacts, checkpoints, and integrations.
 */

import { ProjectStore } from "./projectStore";
import { getRunStore } from "@/lib/db/getStores";
import {
  deleteGateResultsForBaseline,
  deleteProjectBaselines,
  deleteProjectRegressionReports,
  listRegressionBaselines,
} from "@/lib/core/regression/persistence";
import { deleteEvaluationRunsFor, listEvaluationRuns } from "@/lib/core/evals/persistence";
import { deleteProjectCapabilities } from "@/lib/core/capability/persistence";
import { deleteComparisonsFor } from "@/lib/core/comparison/persistence";
import { deleteExperimentsFor } from "@/lib/core/experiment/persistence";
import { deleteIntelligenceForRun } from "@/lib/core/intelligence/persistence";
import { deleteProjectInvestigations } from "@/lib/core/investigation/persistence";
import { deleteProjectPolicyEvidence } from "@/lib/core/policyDrift/persistence";
import { deleteProjectReleases } from "@/lib/core/releases/persistence";
import { deleteReplaysForRun } from "@/lib/core/replay/persistence";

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
      throw new Error(`Project '${projectId}' not found.`);
    }

    if (confirmationInput.trim() !== project.id && confirmationInput.trim() !== project.name) {
      throw new Error(
        `Confirmation mismatch. Expected '${project.id}' or '${project.name}', got '${confirmationInput}'.`
      );
    }

    // Evidence first, project last: a failure keeps the project, so it can be retried.
    const runIds = new Set((await getRunStore().listRuns({ projectId })).map((run) => run.run_id));
    for (const { baseline_id } of await listRegressionBaselines(projectId)) await deleteGateResultsForBaseline(baseline_id);
    await deleteProjectRegressionReports(projectId);
    await deleteProjectBaselines(projectId);
    await deleteProjectInvestigations(projectId);
    await deleteProjectCapabilities(projectId);
    await deleteProjectPolicyEvidence(projectId);
    await deleteProjectReleases(projectId);
    await deleteEvaluationRunsFor(runIds);
    await deleteComparisonsFor(runIds);
    await deleteExperimentsFor(runIds);
    for (const runId of runIds) {
      await deleteReplaysForRun(runId);
      await deleteIntelligenceForRun(runId);
      await getRunStore().deleteRun(runId);
    }
    const deletedRunsCount = runIds.size;

    const deleted = await ProjectStore.deleteProject(projectId);
    return { success: deleted, deletedRunsCount };
  }
}
