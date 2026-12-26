/** A release gate may only pass against a live, untampered, resolvable baseline of the same project. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as gate } from "@/app/api/regressions/gate/route";
import { POST as baselines } from "@/app/api/baselines/route";
import { BaselineManager } from "@/lib/core/regression/baseline";
import { getRegressionBaseline, saveRegressionBaseline } from "@/lib/core/regression/persistence";
import { saveEvalSuite } from "@/lib/core/evals/persistence";
import { getRunStore } from "@/lib/db/getStores";
import { outcome, post, storeRun, suite, useTempStore } from "./helpers";

let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ cleanup } = await useTempStore());
  await saveEvalSuite(suite());
  await storeRun("good", "p1");
  await storeRun("candidate", "p1");
});
afterEach(() => cleanup());

const approve = (over: Record<string, unknown> = {}) => BaselineManager.createBaseline({
  projectId: "p1", runId: "good", configurationHash: "c", evalSuiteId: "s26-suite", evalSuiteVersion: 1, baselineId: "b1", ...over,
});
async function check(candidate = "candidate", baseline = "b1") {
  const res = await gate(post("/api/regressions/gate", { baseline_id: baseline, candidate_run_id: candidate }) as never);
  return { http: res.status, ...(await res.json()) as { status?: string; exit_code?: number; gateResult?: { failure_reasons: string[] } } };
}

describe("regression gate preconditions", () => {
  it("passes an equivalent candidate and fails a regressed one", async () => {
    await approve();
    expect(await check()).toMatchObject({ status: "PASS", exit_code: 0 });
    await storeRun("bad", "p1", outcome("low"));
    expect(await check("bad")).toMatchObject({ status: "FAIL", exit_code: 1 });
  });

  it("refuses a revoked baseline", async () => {
    await approve();
    await BaselineManager.revokeBaseline("b1", "owner", "wrong run approved");
    const result = await check();
    expect(result).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2 });
    expect(result.gateResult?.failure_reasons.join(" ")).toContain("REVOKED");
  });

  it("refuses a superseded baseline", async () => {
    await approve();
    await BaselineManager.supersedeBaseline("b1", { projectId: "p1", runId: "good", configurationHash: "c", evalSuiteId: "s26-suite", evalSuiteVersion: 1 });
    expect(await check()).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2 });
    expect(await check("candidate", "b1_v2")).toMatchObject({ status: "PASS" });
  });

  it("refuses a baseline whose stored evidence no longer matches its approval hash", async () => {
    await approve();
    await storeRun("other", "p1");
    await saveRegressionBaseline({ ...(await getRegressionBaseline("b1"))!, run_id: "other" });
    expect(await check()).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2 });
  });

  it("refuses a baseline whose run is gone", async () => {
    await approve();
    await getRunStore().deleteRun("good");
    expect(await check()).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2 });
  });

  it("refuses a candidate from another project", async () => {
    await approve();
    await storeRun("foreign", "p2");
    expect(await check("foreign")).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2 });
  });

  it("does not approve a baseline for a missing or foreign run", async () => {
    const body = { project_id: "p1", configuration_hash: "c", eval_suite_id: "s26-suite", eval_suite_version: 1 };
    expect((await baselines(post("/api/baselines", { ...body, run_id: "nope" }) as never)).status).toBe(404);
    await storeRun("foreign", "p2");
    expect((await baselines(post("/api/baselines", { ...body, run_id: "foreign" }) as never)).status).toBe(409);
    expect((await baselines(post("/api/baselines", { ...body, run_id: "good" }) as never)).status).toBe(201);
  });

  it("cannot supersede the same baseline twice and overwrite its successor", async () => {
    await approve();
    const next = { projectId: "p1", runId: "good", configurationHash: "c", evalSuiteId: "s26-suite", evalSuiteVersion: 1 };
    await BaselineManager.supersedeBaseline("b1", next);
    await expect(BaselineManager.supersedeBaseline("b1", { ...next, runId: "candidate" })).rejects.toThrow(/SUPERSEDED/);
    expect((await getRegressionBaseline("b1_v2"))?.run_id).toBe("good");
  });
});
