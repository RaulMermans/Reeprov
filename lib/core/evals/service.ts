/** Evaluates stored runs with a stored suite, on their own or as the cases of a dataset version. */

import { ApiError } from "@/lib/api/errors";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";
import { getCanonicalRun } from "../capture/persistence";
import type { EvaluationRun } from "../contracts/evalDefinitions";
import type { RunArtifact } from "../contracts/runArtifact";
import { computeEvalDatasetHash } from "../contracts/evalDefinitions";
import { getEvalDataset, getEvalSuite } from "./persistence";
import { evaluateDataset, evaluateRun } from "./runner";

export interface EvaluateStoredRequest {
  suite: { id: string; version: number };
  target: { runId: string } | { dataset: { id: string; version: number }; caseRuns: Array<{ case_id: string; run_id: string }> };
  /** Whether the caller may use a record of this project. */
  mayUse: (projectId: string) => boolean;
}

export async function evaluateStored({ suite: wanted, target, mayUse }: EvaluateStoredRequest): Promise<EvaluationRun> {
  const pairs = "runId" in target ? [{ case_id: "", run_id: target.runId }] : target.caseRuns;
  if (new Set(pairs.map((p) => p.run_id)).size !== pairs.length || new Set(pairs.map((p) => p.case_id)).size !== pairs.length) {
    throw new ApiError(400, "duplicate_case_run", "Every case needs its own run, once.", true);
  }
  return withStoreTransaction(pairs.map((p) => `run:${p.run_id}`), async () => {
    const runs = new Map<string, RunArtifact>();
    for (const { case_id, run_id } of pairs) {
      const run = await getCanonicalRun(run_id);
      if (!run || !mayUse(run.identity.project_id)) throw new ApiError(404, "run_not_found", `Run '${run_id}' not found.`, true);
      runs.set(case_id, run);
    }
    const [projectId, ...others] = new Set([...runs.values()].map((r) => r.identity.project_id));
    if (others.length > 0) throw new ApiError(409, "project_mismatch", "All runs of one evaluation belong to one project.", true);
    const usable = (asset: { project_id?: string } | null) => asset !== null && (asset.project_id === undefined || asset.project_id === projectId);

    const suite = await getEvalSuite(wanted.id, wanted.version);
    if (!suite || !usable(suite)) throw new ApiError(404, "suite_not_found", `Suite '${wanted.id}@${wanted.version}' not found.`, true);
    if ("runId" in target) return evaluateRun(runs.get("")!, suite);

    const { id, version } = target.dataset;
    const dataset = await getEvalDataset(id, version);
    if (!dataset || !usable(dataset)) throw new ApiError(404, "dataset_not_found", `Dataset '${id}@${version}' not found.`, true);
    if (dataset.state === "RELEASED" && computeEvalDatasetHash(dataset) !== dataset.content_hash) {
      throw new ApiError(409, "dataset_changed", `Dataset '${id}@${version}' is not what was released.`, true);
    }
    const known = new Set(dataset.cases.map((c) => c.case_id));
    const unknown = pairs.find((p) => !known.has(p.case_id));
    if (unknown) throw new ApiError(400, "unknown_case", `Case '${unknown.case_id}' is not in dataset '${id}@${version}'.`, true);
    return evaluateDataset(dataset, suite, async (c) => runs.get(c.case_id) ?? null, { projectId });
  });
}
