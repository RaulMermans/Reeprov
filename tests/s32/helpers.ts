/** Stored runs, suites and datasets, and the real route handlers in front of them. */
import { GET as baselinesGet, POST as baselinesPost } from "@/app/api/baselines/route";
import { GET as datasetsGet, POST as datasetsPost } from "@/app/api/evals/datasets/route";
import { POST as suitesPost } from "@/app/api/evals/suites/route";
import { GET as gateGet, POST as gatePost } from "@/app/api/regressions/gate/route";
import type { EvalDataset } from "@/lib/core/contracts/evalDefinitions";
import type { RegressionGateArtifact, RegressionGateResult } from "@/lib/core/contracts/regression";
import { outcome, storeRun, suite } from "../s26/helpers";
import { answer, OWNER, request, unique } from "../s29/helpers";

export { answer, OWNER, request, unique, outcome, storeRun, suite };

type Body = Record<string, unknown>;
export const call = async <T = Body>(handler: (r: never) => Promise<Response>, path: string, body?: unknown, key: string | undefined = OWNER) => {
  const { status, body: result } = await answer(await handler(request(path, key, body) as never));
  return { status, body: result as unknown as T & { error?: string; message?: string } };
};

export const caseOf = (case_id: string, severity = "high") => ({ case_id, name: case_id, input: { ticket: case_id }, expected: { severity } });
export const putDataset = (body: Body, key?: string) => call<{ dataset: EvalDataset }>(datasetsPost, "/api/evals/datasets", body, key);
export const getDataset = (id: string, version?: number, key?: string) =>
  call<{ dataset: EvalDataset }>(datasetsGet, `/api/evals/datasets?id=${id}${version ? `&version=${version}` : ""}`, undefined, key);
export const putSuite = (body: unknown, key?: string) => call(suitesPost, "/api/evals/suites", body, key);
export const putBaseline = (body: Body, key?: string) => call<{ baseline: { baseline_id: string; evidence_hash: string } }>(baselinesPost, "/api/baselines", body, key);
export const listBaselines = (query = "", key?: string) => call<{ baselines: Array<{ project_id: string }> }>(baselinesGet, `/api/baselines${query}`, undefined, key);

export interface GateAnswer {
  status: string; exit_code: number; gate_id: string; reason_codes: string[]; repeated: boolean;
  gateResult: RegressionGateResult; artifact: RegressionGateArtifact;
}
export const gate = (body: Body, key?: string) => call<GateAnswer>(gatePost, "/api/regressions/gate", body, key);
export const readGate = (id: string, key?: string) =>
  call<{ gateResult: RegressionGateResult; current: boolean; changes: string[]; authorizes_release: boolean; exit_code: number }>(gateGet, `/api/regressions/gate?id=${id}`, undefined, key);

/** Grades the recorded severity against the one that each case expects. */
export const caseSuite = (id: string) => {
  const base = suite(id);
  return {
    ...base,
    definitions: base.definitions.map((d) => ({
      ...d, grader_config: { type: "EXACT_MATCH", field: "evidence.final_outcome.payload.severity", from_case: { expected: "severity" } },
    })),
  };
};

/** A released two-case dataset with an approved baseline over it. */
export async function datasetProject(projectId: string) {
  const [suiteId, datasetId] = [unique("suite"), unique("ds")];
  await putSuite(caseSuite(suiteId));
  await putDataset({ dataset_id: datasetId, project_id: projectId, cases: [caseOf("a"), caseOf("b", "low")] });
  const runs = { a: unique("base-a"), b: unique("base-b") };
  await storeRun(runs.a, projectId, outcome("high"));
  await storeRun(runs.b, projectId, outcome("low"));
  const approved = await putBaseline({
    project_id: projectId, eval_suite_id: suiteId, eval_suite_version: 1, dataset_id: datasetId, dataset_version: 1,
    case_runs: Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id })),
  });
  if (approved.status !== 201) throw new Error(JSON.stringify(approved.body));
  /** Stores one candidate run per case with the given severities. */
  const candidate = async (severities: Record<string, string>, over: Record<string, unknown> = {}) =>
    Promise.all(Object.entries(severities).map(async ([case_id, severity]) => {
      const run_id = unique(`cand-${case_id}`);
      await storeRun(run_id, projectId, { ...outcome(severity), ...over });
      return { case_id, run_id };
    }));
  return { suiteId, datasetId, runs, baselineId: approved.body.baseline.baseline_id, candidate };
}
