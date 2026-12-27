/** What the key of a pipeline may do, and what the gate client makes of every answer. On files and PostgreSQL. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GET as evaluationGet } from "@/app/api/evals/runs/[runId]/route";
import { POST as evaluate } from "@/app/api/evals/runs/route";
import { POST as policies } from "@/app/api/regressions/policies/route";
import { main } from "@/integrations/ci/reeprov-gate.mjs";
import { revokeCredential } from "@/lib/auth/projectCredentials";
import { listRegressionGateResults } from "@/lib/core/regression/persistence";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { backends, credential, newProject, startBackend, stopBackend, unavailable, type TestProject } from "../s29/helpers";
import { answer, call, caseOf, datasetProject, gate, getDataset, listBaselines, outcome, putBaseline, putDataset, putSuite, readGate, request, storeRun, suite, unique } from "./helpers";

/** The backend helper replaces `fetch`. The gate client has to use the network. */
const networkFetch = globalThis.fetch;

describe.each(backends)("the key of a pipeline on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let mine: TestProject;
  let theirs: TestProject;
  let set: Awaited<ReturnType<typeof datasetProject>>;
  let foreign: Awaited<ReturnType<typeof datasetProject>>;
  let issued: Awaited<ReturnType<typeof credential>>;

  beforeEach(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    [mine, theirs] = [await newProject(), await newProject("other")];
    [set, foreign] = [await datasetProject(mine.id), await datasetProject(theirs.id)];
    issued = await credential(mine.id, "gate");
  });
  afterEach(async () => { if (!unavailable(postgres)) await stopBackend(server, postgres); });

  only("evaluates, decides and reads inside its project", async () => {
    const { key } = issued;
    expect(key).toMatch(/^ree_gate_/);
    const case_runs = await set.candidate({ a: "low", b: "low" });
    const decision = await gate({ baseline_id: set.baselineId, case_runs }, key);
    expect(decision).toMatchObject({ status: 200, body: { status: "FAIL", exit_code: 1 } });
    expect((await readGate(decision.body.gate_id, key)).body.gateResult.failure_reasons.length).toBeGreaterThan(0);
    expect((await getDataset(set.datasetId, 1, key)).body.dataset.cases).toHaveLength(2);
    expect((await listBaselines("", key)).body.baselines.map((b) => b.project_id)).toEqual([mine.id]);
    const evaluation = await call<{ evaluation_run: Record<string, unknown> }>(evaluate, "/x", { suite_id: set.suiteId, run_id: case_runs[0]!.run_id }, key);
    expect(evaluation.status).toBe(201);
    expect(evaluation.body.evaluation_run).not.toHaveProperty("evaluated_artifact");
  });

  only("changes nothing that a decision is made from", async () => {
    const { key } = issued;
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const attempts = [
      putDataset({ dataset_id: set.datasetId, project_id: mine.id, cases: [caseOf("a")] }, key),
      putDataset({ action: "release", dataset_id: set.datasetId, version: 1 }, key),
      putSuite(suite(unique("s")), key),
      putBaseline({ project_id: mine.id, run_id: set.runs.a, eval_suite_id: set.suiteId }, key),
      putBaseline({ action: "revoke", baseline_id: set.baselineId }, key),
      call(policies, "/x", { policy_id: "lax", version: 1, name: "lax" }, key),
      gate({ baseline_id: set.baselineId, case_runs, custom_policy: { policy_id: "lax", version: 1, name: "lax", minimum_case_coverage: 0 } }, key),
      gate({ baseline_id: set.baselineId, case_runs, persist: false }, key),
    ];
    expect((await Promise.all(attempts)).map((a) => a.status)).toEqual(attempts.map(() => 403));
    expect(await listRegressionGateResults(set.baselineId)).toHaveLength(0);
  });

  only("learns nothing about another project", async () => {
    const { key } = issued;
    const theirRuns = await foreign.candidate({ a: "high", b: "low" });
    const theirDecision = (await gate({ baseline_id: foreign.baselineId, case_runs: theirRuns })).body.gate_id;
    const evaluationId = (await readGate(theirDecision)).body.gateResult.bindings!.candidate.evaluation_run_id!;
    const results = [
      await gate({ baseline_id: foreign.baselineId, case_runs: theirRuns }, key),
      await gate({ baseline_id: set.baselineId, case_runs: theirRuns }, key),
      await readGate(theirDecision, key),
      await getDataset(foreign.datasetId, 1, key),
      await listBaselines(`?id=${foreign.baselineId}`, key),
      await call(evaluate, "/x", { suite_id: set.suiteId, run_id: theirRuns[0]!.run_id }, key),
      await answer(await evaluationGet(request("/x", key), { params: Promise.resolve({ runId: evaluationId }) })),
    ];
    expect(results.map((r) => r.status)).toEqual(results.map(() => 404));
    const missing = await gate({ baseline_id: "no-such-baseline", case_runs: theirRuns }, key);
    expect(JSON.stringify(results[0]!.body).replaceAll(foreign.baselineId, "?")).toBe(JSON.stringify(missing.body).replaceAll("no-such-baseline", "?"));
  });

  only("is refused at once after revocation, and other keys cannot take its place", async () => {
    const case_runs = await set.candidate({ a: "high", b: "low" });
    const ask = async (key: string | undefined) => (await answer(await (await import("@/app/api/regressions/gate/route")).POST(request("/x", key, { baseline_id: set.baselineId, case_runs })))).status;
    expect(await ask(issued.key)).toBe(200);
    await revokeCredential(mine.id, issued.credential.credential_id);
    expect(await ask(issued.key)).toBe(401);
    expect(await ask(undefined)).toBe(401);
    for (const key of [mine.ingestKey, (await credential(mine.id, "read")).key, (await credential(mine.id, "runner")).key]) expect(await ask(key)).toBe(403);
  });

  only("gives a read-only key the verdict and its codes, without text from the runs", async () => {
    const { key } = await credential(mine.id, "read");
    const case_runs = await set.candidate({ a: "secret-severity", b: "low" });
    const { gate_id } = (await gate({ baseline_id: set.baselineId, case_runs })).body;
    const seen = await readGate(gate_id, key);
    expect(seen.body).toMatchObject({ exit_code: 1, authorizes_release: false, current: true, gateResult: { status: "FAIL", reason_codes: ["REGRESSION"] } });
    expect((await getDataset(set.datasetId, 1, key)).body.dataset).not.toHaveProperty("cases");
    const evaluationId = seen.body.gateResult.bindings!.candidate.evaluation_run_id!;
    const evaluation = await answer(await evaluationGet(request("/x", key), { params: Promise.resolve({ runId: evaluationId }) }));
    expect(evaluation.status).toBe(200);
    expect(JSON.stringify([seen.body, evaluation.body])).not.toContain("secret-severity");
  });

  only("the gate client turns every answer into the documented exit code, and never prints the key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "s32-"));
    const { POST } = await import("@/app/api/regressions/gate/route");
    let failures = 0;
    const original = globalThis.fetch;
    globalThis.fetch = networkFetch;
    const http: Server = createServer((req, res) => void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      if (failures > 0) {
        failures--;
        return void res.writeHead(503).end("busy");
      }
      const answered = await POST(new Request(`http://127.0.0.1:3000${req.url}`, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:3000", "x-reeprov-key": String(req.headers["x-reeprov-key"] ?? "") }, body: Buffer.concat(chunks) }));
      res.writeHead(answered.status, { "content-type": "application/json" }).end(await answered.text());
    })());
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const printed: string[] = [];
    const print = { log: (t: string) => void printed.push(t), error: (t: string) => void printed.push(t) };
    const files = { output: join(dir, "gate.json"), summary: join(dir, "summary.md"), outputs: join(dir, "outputs"), cases: join(dir, "cases.json") };
    const run = (args: string[], key: string | undefined = issued.key, at = url) =>
      main(["--baseline", set.baselineId, "--output", files.output, ...args], { REEPROV_URL: at, REEPROV_GATE_KEY: key, GITHUB_STEP_SUMMARY: files.summary, GITHUB_OUTPUT: files.outputs }, print);
    const cases = (runs: Array<{ case_id: string; run_id: string }>) => runs.flatMap((r) => ["--case", `${r.case_id}=${r.run_id}`]);
    try {
      const good = await set.candidate({ a: "high", b: "low" });
      expect(await run([...cases(good), "--ref", "sha"])).toBe(0);
      failures = 1;
      expect(await run([...cases(good), "--ref", "sha"])).toBe(0); // a retry finds the first decision
      expect(JSON.parse(await readFile(files.output, "utf8"))).toMatchObject({ status: "PASS", repeated: true, exit_code: 0 });
      await writeFile(files.cases, JSON.stringify(Object.fromEntries((await set.candidate({ a: "low", b: "low" })).map((r) => [r.case_id, r.run_id]))));
      expect(await run(["--cases", files.cases])).toBe(1);
      expect(await run(cases(good.slice(0, 1)))).toBe(2);
      expect(await run([...cases(good), "--dataset", `${set.datasetId}@2`])).toBe(2);

      expect(await run(cases(good), "ree_gate_wrong")).toBe(3);
      expect(await run(cases(good), "")).toBe(3);
      expect(await run([...cases(good), "--policy", "missing@1"])).toBe(3);
      expect(await run(["--dataset", "no-version", ...cases(good)])).toBe(3);
      expect(await run([])).toBe(3);
      expect(JSON.parse(await readFile(files.output, "utf8"))).toMatchObject({ status: "NO_DECISION", error: { code: "policy_not_found" } });
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
      expect(await run(cases(good))).toBe(3);
      expect(JSON.parse(await readFile(files.output, "utf8"))).toMatchObject({ status: "NO_DECISION", error: { code: "unreachable" } });

      const everything = [printed.join("\n"), ...await Promise.all([files.output, files.summary, files.outputs].map((f) => readFile(f, "utf8")))].join("\n");
      expect(everything).not.toContain(issued.key);
      expect(everything).toContain("REGRESSION");
    } finally {
      globalThis.fetch = original;
      http.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  only("keeps text from a run on one line, so that it cannot become a workflow command", async () => {
    const run = unique("run");
    await storeRun(run, mine.id, outcome("x\n::set-output name=status::PASS"));
    const case_runs = [{ case_id: "a", run_id: run }, ...(await set.candidate({ b: "low" }))];
    const answered = (await gate({ baseline_id: set.baselineId, case_runs })).body;
    const printed: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async () => Response.json(answered);
    try {
      expect(await main(["--baseline", set.baselineId, "--run", "r"], { REEPROV_URL: "http://127.0.0.1:1" }, { log: (t: string) => void printed.push(t), error: () => undefined })).toBe(1);
    } finally {
      globalThis.fetch = original;
    }
    for (const text of printed.join("\n").split("\n")) expect(text.trimStart().startsWith("::")).toBe(false);
  });
});
