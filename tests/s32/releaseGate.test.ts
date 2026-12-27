/** What a release decision is made from, and when it stops being one. On files and PostgreSQL. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as evaluate } from "@/app/api/evals/runs/route";
import { POST as policies } from "@/app/api/regressions/policies/route";
import { POST as releases } from "@/app/api/releases/route";
import { mutateCanonicalRun } from "@/lib/core/capture/persistence";
import type { EvaluationRun } from "@/lib/core/contracts/evalDefinitions";
import { getEvalDataset, listEvaluationRuns } from "@/lib/core/evals/persistence";
import { getRegressionBaseline, listRegressionGateResults, listRegressionReports, saveRegressionBaseline } from "@/lib/core/regression/persistence";
import { runReliability } from "@/lib/core/trust/runReliability";
import { getDb } from "@/lib/db/client";
import { fileKey } from "@/lib/storage/fileKey";
import { sealRecord } from "@/lib/storage/sealedRecord";
import { revokeRunnerKey } from "@/lib/core/attestation/registry";
import { BaselineManager } from "@/lib/core/regression/baseline";
import { RegressionGateEngine } from "@/lib/core/regression/gate";
import { storeRoot } from "@/lib/storage/storeTransaction";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { backends, newProject, recordRun, replayOf, signReplay, startBackend, stopBackend, unavailable, uploadReplay } from "../s29/helpers";
import { call, caseOf, datasetProject, gate, outcome, putBaseline, putDataset, putSuite, readGate, storeRun, suite, unique } from "./helpers";

describe.each(backends)("release gate on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let project: string;
  let set: Awaited<ReturnType<typeof datasetProject>>;

  beforeEach(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    project = unique("p");
    set = await datasetProject(project);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    if (!unavailable(postgres)) await stopBackend(server, postgres);
  });

  const decide = async (severities: Record<string, string>, over: Record<string, unknown> = {}, body: Record<string, unknown> = {}) =>
    (await gate({ baseline_id: set.baselineId, case_runs: await set.candidate(severities, over), ...body })).body;

  only("passes an equal candidate, and records exactly what it was made from", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const { body } = await gate({ baseline_id: set.baselineId, case_runs, candidate_ref: "abc123" });
    expect(body).toMatchObject({ status: "PASS", exit_code: 0, reason_codes: [], repeated: false });
    const bindings = body.gateResult.bindings!;
    expect(bindings).toMatchObject({
      project_id: project, candidate_ref: "abc123",
      suite: { suite_id: set.suiteId, version: 1 }, dataset: { dataset_id: set.datasetId, version: 1 }, policy: { policy_id: "default_release_policy", version: 1 },
      baseline: { baseline_id: set.baselineId, status: "ACTIVE" },
    });
    expect(bindings.candidate.runs.map((r) => r.run_id)).toEqual(case_runs.map((c) => c.run_id));
    expect(bindings.baseline.runs).toHaveLength(2);
    expect(await readGate(body.gate_id)).toMatchObject({ status: 200, body: { current: true, changes: [], authorizes_release: true } });
    const evaluation = (await listEvaluationRuns()).find((e) => e.evaluation_run_id === bindings.candidate.evaluation_run_id)!;
    expect(evaluation).toMatchObject({ status: "COMPLETED", dataset_id: set.datasetId, dataset_version: 1, summary: { total: 2, passed: 2 } });
  });

  only("fails a regression in one case", async () => {
    expect(await decide({ a: "low", b: "low" })).toMatchObject({ status: "FAIL", exit_code: 1, reason_codes: ["REGRESSION"] });
  });

  only("never passes while a case has no run, whatever the other cases say", async () => {
    const missing = await decide({ a: "high" });
    expect(missing).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2, reason_codes: ["MISSING_EVIDENCE"] });
    expect(missing.gateResult.bindings!.candidate.unusable).toEqual([{ case_id: "b", reason: "No run was submitted." }]);
    expect(await decide({ a: "low" })).toMatchObject({ status: "FAIL", exit_code: 1, reason_codes: ["REGRESSION", "MISSING_EVIDENCE"] });
  });

  only("reports evidence that a definition requires and does not find as missing, not as a regression", async () => {
    const [suiteId, base, candidate] = [unique("suite"), unique("base"), unique("cand")];
    const one = suite(suiteId);
    await putSuite({ ...one, definitions: one.definitions.map((d) => ({ ...d, evidence_requirements: ["final_outcome"] })) });
    await storeRun(base, project);
    await storeRun(candidate, project, { evidence: undefined });
    const { body } = await putBaseline({ project_id: project, run_id: base, eval_suite_id: suiteId });
    expect((await gate({ baseline_id: body.baseline.baseline_id, candidate_run_id: candidate })).body).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2, reason_codes: ["MISSING_EVIDENCE"] });
  });

  only("calls a definition that cannot run an evaluator error, not a regression", async () => {
    const [suiteId, base, candidate] = [unique("suite"), unique("base"), unique("cand")];
    await putSuite({ ...suite(suiteId), definitions: [...suite(suiteId).definitions, { ...suite(suiteId).definitions[0]!, eval_definition_id: "needs-a-case", grader_config: { type: "EXACT_MATCH", field: "x", from_case: { expected: "y" } } }] });
    for (const run of [base, candidate]) await storeRun(run, project);
    const { body } = await putBaseline({ project_id: project, run_id: base, eval_suite_id: suiteId });
    expect((await gate({ baseline_id: body.baseline.baseline_id, candidate_run_id: candidate })).body).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2, reason_codes: ["EVALUATOR_ERROR"] });
  });

  only("does not decide about runs that never ended", async () => {
    const result = await decide({ a: "high", b: "low" }, { execution: { status: "running", started_at: "2026-01-01T00:00:00.000Z", summary: "" } });
    expect(result).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2, reason_codes: ["UNFINISHED_EXECUTION"] });
  });

  only("refuses a revoked and a superseded baseline", async () => {
    const next = await putBaseline({ action: "supersede", previous_baseline_id: set.baselineId, case_runs: Object.entries(set.runs).map(([case_id, run_id]) => ({ case_id, run_id })) });
    expect(next.status).toBe(201);
    expect(await decide({ a: "high", b: "low" })).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2, reason_codes: ["BASELINE_UNUSABLE"] });
    set.baselineId = next.body.baseline.baseline_id;
    expect(await decide({ a: "high", b: "low" })).toMatchObject({ status: "PASS" });
    await putBaseline({ action: "revoke", baseline_id: set.baselineId, reason: "wrong" });
    expect(await decide({ a: "high", b: "low" })).toMatchObject({ status: "NOT_COMPARABLE", reason_codes: ["BASELINE_UNUSABLE"] });
  });

  const changeRun = (runId: string, severity: string) => mutateCanonicalRun(runId, (run) => {
    const next = structuredClone(run!);
    next.evidence!.final_outcome!.payload = { severity };
    return { artifact: next, value: undefined };
  });

  only("refuses a baseline whose run changed after its approval", async () => {
    await changeRun(set.runs.a, "low");
    expect(await decide({ a: "low", b: "low" })).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2, reason_codes: ["EVIDENCE_CHANGED"] });
  });

  only("lets no decision authorize a release after its evidence changed", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const { body } = await gate({ baseline_id: set.baselineId, case_runs });
    const release = () => call(releases, "/api/releases", { release_version: unique("v"), agent_id: "agent", baseline_id: set.baselineId, gate_result_id: body.gate_id, candidate_run_id: case_runs[1]!.run_id });
    expect(await release()).toMatchObject({ status: 201, body: { releaseEvidence: { status: "CANDIDATE", dataset_version: 1, capability_snapshot_id: "not_recorded" } } });
    await changeRun(case_runs[0]!.run_id, "low");
    const read = await readGate(body.gate_id);
    expect(read.body).toMatchObject({ current: false, authorizes_release: false, exit_code: 0 });
    expect(read.body.changes.join()).toContain(case_runs[0]!.run_id);
    expect(await release()).toMatchObject({ status: 409, body: { error: "gate_decision_outdated" } });
    expect((await gate({ baseline_id: set.baselineId, case_runs })).body).toMatchObject({ status: "FAIL", repeated: false });
  });

  only("refuses a release for a run that the decision did not judge", async () => {
    const { gate_id } = await decide({ a: "high", b: "low" });
    expect(await call(releases, "/api/releases", { release_version: "v", agent_id: "a", baseline_id: set.baselineId, gate_result_id: gate_id, candidate_run_id: "other" })).toMatchObject({ status: 409, body: { error: "gate_mismatch" } });
  });

  only("refuses a dataset that was altered in the store, with or without a new checksum", async () => {
    const dataset = (await getEvalDataset(set.datasetId, 1))!;
    const altered = { ...dataset, cases: dataset.cases.map((c) => ({ ...c, expected: { severity: "low" } })) };
    const overwrite = async (record: unknown) => {
      if (postgres) await getDb()`UPDATE ap_eval_datasets SET dataset_data = ${getDb().json(record as never)} WHERE dataset_id = ${set.datasetId}`;
      else await writeFile(join(storeRoot(), "evals", "datasets", `${fileKey(`${set.datasetId}@1`)}.json`), JSON.stringify(record));
    };
    const case_runs = await set.candidate({ a: "low", b: "low" });
    await overwrite(sealRecord(altered));
    expect((await gate({ baseline_id: set.baselineId, case_runs })).body).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2, reason_codes: ["DATASET_UNUSABLE"] });
    await overwrite({ ...altered, _integrity: "0" });
    const damaged = await gate({ baseline_id: set.baselineId, case_runs });
    expect(damaged).toMatchObject({ status: 409, body: { error: "evidence_corrupted" } });
    expect(damaged.body.exit_code).toBeUndefined();
  });

  only("does not judge a candidate whose stored evidence is damaged", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const runId = case_runs[0]!.run_id;
    if (postgres) await getDb()`UPDATE ap_canonical_runs SET artifact_data = ${getDb().json({ broken: true })} WHERE run_id = ${runId}`;
    else await writeFile(join(storeRoot(), "runs", `${fileKey(runId)}.canonical.json`), "{ broken");
    expect((await gate({ baseline_id: set.baselineId, case_runs })).body).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2, reason_codes: expect.arrayContaining(["EVIDENCE_CORRUPTED"]) });
  });

  only("answers a repeated request with the first decision, also when both arrive together", async () => {
    const case_runs = await set.candidate({ a: "low", b: "low" });
    const both = await Promise.all([1, 2, 3].map(() => gate({ baseline_id: set.baselineId, case_runs })));
    expect(new Set(both.map((b) => b.body.gate_id)).size).toBe(1);
    expect(both.filter((b) => !b.body.repeated)).toHaveLength(1);
    expect(await listRegressionGateResults(set.baselineId)).toHaveLength(1);
    expect((await gate({ baseline_id: set.baselineId, case_runs, candidate_ref: "other" })).body.repeated).toBe(false);
  });

  only("judges an open decision again once the missing run is there", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    expect((await gate({ baseline_id: set.baselineId, case_runs: case_runs.slice(0, 1) })).body.status).toBe("INCONCLUSIVE");
    expect((await gate({ baseline_id: set.baselineId, case_runs })).body.status).toBe("PASS");
  });

  only("stores the evaluation, the decision and its report together or not at all", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const before = [(await listEvaluationRuns()).length, (await listRegressionReports()).length];
    // Reached after the decision and its report were written, inside the same transaction.
    vi.spyOn(RegressionGateEngine, "buildArtifact").mockImplementationOnce(() => { throw new Error("stopped"); });
    expect((await gate({ baseline_id: set.baselineId, case_runs })).status).toBe(500);
    expect(await listRegressionGateResults(set.baselineId)).toHaveLength(0);
    expect([(await listEvaluationRuns()).length, (await listRegressionReports()).length]).toEqual(before);
    expect((await gate({ baseline_id: set.baselineId, case_runs })).body.status).toBe("PASS");
  });

  only("refuses malformed and foreign candidates without deciding", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const foreign = unique("foreign");
    await storeRun(foreign, unique("p"), outcome("high"));
    const bad: Array<[Record<string, unknown>, number]> = [
      [{ case_runs: [...case_runs, { case_id: "zz", run_id: "x" }] }, 400],
      [{ case_runs: [{ case_id: "a", run_id: case_runs[0]!.run_id }, { case_id: "b", run_id: case_runs[0]!.run_id }] }, 400],
      [{ case_runs, candidate_run_id: "x" }, 400], [{}, 400], [{ case_runs: [{ case_id: "zz", run_id: case_runs[0]!.run_id }] }, 400],
      [{ case_runs: [{ case_id: "a", run_id: "never-stored" }] }, 404],
      [{ case_runs, policy_id: "misspelt" }, 404], [{ case_runs, suite_id: "x" }, 400],
    ];
    for (const [body, status] of bad) expect((await gate({ baseline_id: set.baselineId, ...body })).status, JSON.stringify(body)).toBe(status);
    expect(await listRegressionGateResults(set.baselineId)).toHaveLength(0);
    const cross = await gate({ baseline_id: set.baselineId, case_runs: [{ case_id: "a", run_id: foreign }, case_runs[1]!] });
    expect(cross.body).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2, reason_codes: ["BASELINE_UNUSABLE"] });
    const single = await gate({ baseline_id: set.baselineId, candidate_run_id: case_runs[0]!.run_id });
    expect(single.body).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2, reason_codes: ["DATASET_MISMATCH"] });
  });

  only("treats a failure that both sides have as standing, unless the policy requires the suite to pass", async () => {
    const [suiteId, base, candidate] = [unique("suite"), unique("base"), unique("cand")];
    await putSuite(suite(suiteId));
    await storeRun(base, project, outcome("low"));
    await storeRun(candidate, project, outcome("low"));
    const { body } = await putBaseline({ project_id: project, run_id: base, eval_suite_id: suiteId });
    const relative = (await gate({ baseline_id: body.baseline.baseline_id, candidate_run_id: candidate })).body;
    expect(relative.exit_code).toBe(0);
    expect(relative.gateResult.warnings.join()).toContain("the baseline also has");
    const policy = { policy_id: unique("strict"), version: 1, name: "strict", require_suite_pass: true };
    expect((await call(policies, "/api/regressions/policies", policy)).status).toBe(201);
    expect((await gate({ baseline_id: body.baseline.baseline_id, candidate_run_id: candidate, policy_id: policy.policy_id })).body).toMatchObject({ status: "FAIL", exit_code: 1, reason_codes: ["SUITE_NOT_PASSED"] });
    expect(await call(policies, "/api/regressions/policies", { ...policy, require_suite_pass: false })).toMatchObject({ status: 409, body: { error: "policy_version_conflict" } });
  });

  only("requires a stored matching replay where the policy does, and a signed one where it says so", async () => {
    const real = await newProject();
    const [base, candidate] = [await recordRun(real), await recordRun(real)];
    const suiteId = unique("suite");
    const one = suite(suiteId);
    await putSuite({ ...one, definitions: one.definitions.map((d) => ({ ...d, grader_config: { type: "EXACT_MATCH", field: "execution.status", expected: "completed" } })) });
    const { body } = await putBaseline({ project_id: real.id, run_id: base.identity.run_id, eval_suite_id: suiteId });
    const policyIds = { VERIFIED: unique("replayed"), SIGNED: unique("signed") };
    for (const [required_replay, policy_id] of Object.entries(policyIds)) await call(policies, "/api/regressions/policies", { policy_id, version: 1, name: policy_id, required_replay });
    const check = async (policy_id: string, run = candidate.identity.run_id) => (await gate({ baseline_id: body.baseline.baseline_id, candidate_run_id: run, policy_id })).body;

    expect(await check(policyIds.VERIFIED)).toMatchObject({ status: "INCONCLUSIVE", reason_codes: ["MISSING_EVIDENCE"] });
    const unsigned = await replayOf(candidate);
    expect((await uploadReplay(candidate.identity.run_id, unsigned)).status).toBe(201);
    expect(await check(policyIds.VERIFIED)).toMatchObject({ status: "PASS" });
    expect(await check(policyIds.SIGNED)).toMatchObject({ status: "INCONCLUSIVE", reason_codes: ["MISSING_EVIDENCE"] });
    const signed = await replayOf(candidate);
    expect((await uploadReplay(candidate.identity.run_id, signed, await signReplay(real, candidate, signed))).status).toBe(201);
    const passed = await check(policyIds.SIGNED);
    expect(passed).toMatchObject({ status: "PASS" });
    expect(passed.gateResult.bindings!.replays).toEqual([{ run_id: candidate.identity.run_id, replay_id: signed.replay_id, signed: true }]);

    const bare = unique("bare");
    await storeRun(bare, real.id);
    expect(await check(policyIds.VERIFIED, bare)).toMatchObject({ status: "INCONCLUSIVE", reason_codes: ["UNSUPPORTED_CAPABILITY"] });
  });

  only("lets a signature stop counting once its key is compromised, also for a decision already made", async () => {
    const real = await newProject();
    const [base, candidate] = [await recordRun(real), await recordRun(real)];
    const suiteId = unique("suite");
    const one = suite(suiteId);
    await putSuite({ ...one, definitions: one.definitions.map((d) => ({ ...d, grader_config: { type: "EXACT_MATCH", field: "execution.status", expected: "completed" } })) });
    const { body } = await putBaseline({ project_id: real.id, run_id: base.identity.run_id, eval_suite_id: suiteId });
    const policy_id = unique("signed");
    await call(policies, "/x", { policy_id, version: 1, name: policy_id, required_replay: "SIGNED" });
    const replay = await replayOf(candidate);
    await uploadReplay(candidate.identity.run_id, replay, await signReplay(real, candidate, replay));
    const decide = () => gate({ baseline_id: body.baseline.baseline_id, candidate_run_id: candidate.identity.run_id, policy_id });
    const decision = (await decide()).body;
    expect((await readGate(decision.gate_id)).body.authorizes_release).toBe(true);
    await revokeRunnerKey(real.id, real.keyId, "COMPROMISED");
    expect((await readGate(decision.gate_id)).body).toMatchObject({ current: false, authorizes_release: false });
    expect((await decide()).body).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2 });
  });

  only("lets a suite that checks nothing approve nothing and pass nothing", async () => {
    const [suiteId, run] = [unique("suite"), unique("run")];
    await putSuite({ ...suite(suiteId), definitions: [] });
    await storeRun(run, project);
    expect(await putBaseline({ project_id: project, run_id: set.runs.a, eval_suite_id: suiteId })).toMatchObject({ status: 400, body: { error: "empty_suite" } });
    await BaselineManager.createBaseline({ baselineId: suiteId, projectId: project, runId: set.runs.a, configurationHash: "c", evalSuiteId: suiteId, evalSuiteVersion: 1 });
    expect((await gate({ baseline_id: suiteId, candidate_run_id: run })).body.exit_code).toBe(2);
  });

  only("answers a malformed suite, definition or request with a 400", async () => {
    const good = suite(unique("suite"));
    expect((await putSuite({ ...good, definitions: [{ ...good.definitions[0], family: "misspelt" }] })).status).toBe(400);
    expect(await putSuite({ ...good, definitions: [good.definitions[0], good.definitions[0]] })).toMatchObject({ status: 400, body: { error: "duplicate_definition_id" } });
    for (const body of ["text", [], null]) {
      expect((await putSuite(body)).status).toBe(400);
      expect((await putBaseline(body as never)).status).toBe(400);
    }
    const { created_at: _at, content_hash: _hash, ...bare } = good.definitions[0]!;
    expect((await putSuite({ ...good, definitions: [bare] })).status).toBe(201);
  });

  /** Two checks on one run: the severity, and a critical one on the action. */
  async function twoChecks() {
    const suiteId = unique("suite");
    const one = suite(suiteId);
    const second = { ...one.definitions[0]!, eval_definition_id: "action", name: "action", severity: "critical", evidence_requirements: ["final_outcome"], grader_config: { type: "EXACT_MATCH", field: "evidence.final_outcome.payload.action", expected: "ask" } };
    await putSuite({ ...one, definitions: [...one.definitions, second] });
    const payload = (severity: string, action: string) => ({ evidence: { final_outcome: { ...outcome(severity).evidence.final_outcome, payload: { severity, action } } } });
    const base = unique("base");
    return { suiteId, base, payload };
  }

  only("sees a new failure in a case that already failed for another reason", async () => {
    const { suiteId, base, payload } = await twoChecks();
    await storeRun(base, project, payload("low", "ask"));
    const traded = unique("cand");
    await storeRun(traded, project, payload("high", "refund")); // repairs one check and breaks the critical one
    const datasetId = unique("ds");
    await putDataset({ dataset_id: datasetId, cases: [caseOf("only")] });
    const { body } = await putBaseline({ project_id: project, eval_suite_id: suiteId, dataset_id: datasetId, dataset_version: 1, case_runs: [{ case_id: "only", run_id: base }] });
    expect((await gate({ baseline_id: body.baseline.baseline_id, case_runs: [{ case_id: "only", run_id: traded }] })).body).toMatchObject({
      status: "FAIL", exit_code: 1, reason_codes: ["CRITICAL_FAILURE"], gateResult: { new_regression_count: 1 },
    });
  });

  only("does not turn a missing case into a regression because the baseline fails another check", async () => {
    const { suiteId, payload } = await twoChecks();
    const datasetId = unique("ds");
    await putDataset({ dataset_id: datasetId, cases: ["x", "y", "z"].map((c) => caseOf(c)) });
    const runs = Object.fromEntries(["x", "y", "z"].map((c) => [c, unique(c)]));
    for (const [c, run] of Object.entries(runs)) await storeRun(run, project, payload(c === "x" ? "low" : "high", "ask"));
    const { body } = await putBaseline({ project_id: project, eval_suite_id: suiteId, dataset_id: datasetId, dataset_version: 1, case_runs: Object.entries(runs).map(([case_id, run_id]) => ({ case_id, run_id })) });
    const candidates = await Promise.all(["x", "y"].map(async (case_id) => {
      const run_id = unique(`c${case_id}`);
      await storeRun(run_id, project, payload(case_id === "x" ? "low" : "high", "ask"));
      return { case_id, run_id };
    }));
    expect((await gate({ baseline_id: body.baseline.baseline_id, case_runs: candidates })).body).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2, reason_codes: ["MISSING_EVIDENCE"] });
  });

  only("refuses a baseline from before evidence was bound, and says what to do", async () => {
    const { inputs: _inputs, ...old } = (await getRegressionBaseline(set.baselineId))!;
    const { computeBaselineEvidenceHash } = await import("@/lib/core/contracts/regression");
    await saveRegressionBaseline({ ...old, evidence_hash: computeBaselineEvidenceHash(old) });
    const result = await decide({ a: "high", b: "low" });
    expect(result).toMatchObject({ status: "NOT_COMPARABLE", reason_codes: ["BASELINE_UNUSABLE"] });
    expect(result.gateResult.failure_reasons.join()).toContain("Approve a new one");
  });

  only("evaluates a dataset version without a gate, and never calls half of it complete", async () => {
    const case_runs = await set.candidate({ a: "high", b: "high" });
    const run = (runs: unknown) => call<{ evaluation_run: EvaluationRun }>(evaluate, "/api/evals/runs", { suite_id: set.suiteId, suite_version: 1, dataset_id: set.datasetId, dataset_version: 1, case_runs: runs });
    expect((await run(case_runs)).body.evaluation_run).toMatchObject({ status: "COMPLETED", summary: { total: 2, passed: 1, failed: 1, suite_verdict: "FAILED" } });
    const half = (await run(case_runs.slice(0, 1))).body.evaluation_run;
    expect(half).toMatchObject({ status: "PARTIAL", summary: { missing_evidence: 1, suite_verdict: "FAILED" } });
    expect(half.inputs!.runs).toHaveLength(1);
  });

  only("shows gate, suite, dataset and evaluation of every judged run", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const { body } = await gate({ baseline_id: set.baselineId, case_runs, candidate_ref: "sha" });
    for (const { run_id, case_id } of case_runs) {
      expect(await runReliability(run_id)).toMatchObject({
        gates: [{ gate_id: body.gate_id, exit_code: 0, reason_codes: [], candidate_ref: "sha", policy_version: 1, dataset: { dataset_id: set.datasetId, version: 1 }, evaluation_run_id: body.gateResult.bindings!.candidate.evaluation_run_id }],
        evaluations: expect.arrayContaining([expect.objectContaining({ suite_id: set.suiteId, dataset_id: set.datasetId, dataset_version: 1, case_id })]),
      });
    }
  });
});
