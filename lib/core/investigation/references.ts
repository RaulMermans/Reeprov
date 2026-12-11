import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getRunComparison } from "@/lib/core/comparison/persistence";
import { getEvaluationRun } from "@/lib/core/evals/persistence";
import { getRegressionReport } from "@/lib/core/regression/persistence";
import { getReplayResult } from "@/lib/core/replay/persistence";
import { getRunStore } from "@/lib/db/getStores";
import { InvestigationError } from "./errors";

export async function assertProjectRun(projectId: string, runId: string): Promise<void> {
  const run = await getRunStore().getRun(runId);
  const canonical = await getCanonicalRun(runId);
  const owner = run?.runRecord.project_id ?? canonical?.identity.project_id;
  if (!owner) throw new InvestigationError("unknown_run", "Referenced execution not found.", 404);
  if (owner !== projectId) throw new InvestigationError("cross_project", "Cannot attach evidence from another project.", 403);
}

export async function assertBoundary(runId: string, boundaryId: string): Promise<void> {
  const canonical = await getCanonicalRun(runId);
  if (!canonical) throw new InvestigationError("unknown_run", "Referenced execution not found.", 404);
  const inBoundaries = canonical.boundaries.some((b) => b.boundary_id === boundaryId);
  const inSteps = canonical.trajectory.some((s) => s.step_id === boundaryId);
  if (!inBoundaries && !inSteps) {
    throw new InvestigationError("unknown_boundary", `Boundary '${boundaryId}' is not present on execution '${runId}'.`, 400);
  }
}

export async function assertComparisonForProject(
  projectId: string,
  comparisonId: string,
  expected?: { baselineRunId?: string; candidateRunId?: string },
) {
  const comparison = await getRunComparison(comparisonId);
  if (!comparison) throw new InvestigationError("unknown_comparison", "Comparison not found.", 404);
  if (comparison.project_id && comparison.project_id !== projectId) {
    throw new InvestigationError("cross_project", "Comparison belongs to another project.", 403);
  }
  if (expected?.baselineRunId && comparison.baseline_run_id !== expected.baselineRunId) {
    throw new InvestigationError("incompatible_evidence", "Comparison baseline does not match the investigation baseline.", 400);
  }
  if (expected?.candidateRunId && comparison.candidate_run_id !== expected.candidateRunId) {
    throw new InvestigationError("incompatible_evidence", "Comparison candidate does not match the experiment candidate.", 400);
  }
  await assertProjectRun(projectId, comparison.baseline_run_id);
  await assertProjectRun(projectId, comparison.candidate_run_id);
  return comparison;
}

export async function assertEvaluationForProject(
  projectId: string,
  evaluationRunId: string,
  expectedRunId?: string,
) {
  const evalRun = await getEvaluationRun(evaluationRunId);
  if (!evalRun) throw new InvestigationError("unknown_eval", "Evaluation run not found.", 404);
  for (const runId of evalRun.target_run_ids) {
    await assertProjectRun(projectId, runId);
  }
  if (expectedRunId && !evalRun.target_run_ids.includes(expectedRunId)) {
    throw new InvestigationError("incompatible_evidence", "Evaluation does not target the required execution.", 400);
  }
  return evalRun;
}

export async function assertRegressionForProject(projectId: string, reportId: string) {
  const report = await getRegressionReport(reportId);
  if (!report) throw new InvestigationError("unknown_regression", "Regression report not found.", 404);
  const owner = (report as { project_id?: string }).project_id;
  if (owner && owner !== projectId) {
    throw new InvestigationError("cross_project", "Regression report belongs to another project.", 403);
  }
  return report;
}

export async function assertReplay(replayId: string, expectedSourceRunId?: string) {
  const replay = await getReplayResult(replayId);
  if (!replay) throw new InvestigationError("unknown_replay", "Replay result not found.", 404);
  if (expectedSourceRunId && replay.source_run_id !== expectedSourceRunId) {
    throw new InvestigationError("incompatible_evidence", "Replay result is not for the investigation baseline.", 400);
  }
  return replay;
}
