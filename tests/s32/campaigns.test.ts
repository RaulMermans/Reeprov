/** D7: one runner, one store, two names of which one is deprecated. And the command line over the same gate. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as campaignGet } from "@/app/api/evaluation-campaigns/[campaignId]/route";
import { POST as campaignPlan } from "@/app/api/evaluation-campaigns/plan/route";
import { GET as campaignsGet, POST as campaignsPost } from "@/app/api/evaluation-campaigns/route";
import { GET as experimentGet } from "@/app/api/experiments/[experimentId]/route";
import { GET as experimentsGet, POST as experimentsPost } from "@/app/api/experiments/route";
import { POST as releases } from "@/app/api/releases/route";
import { runGateCli } from "@/scripts/gate-cli";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { backends, startBackend, stopBackend, unavailable } from "../s29/helpers";
import { call, datasetProject, gate, OWNER, readGate, request, unique } from "./helpers";

const definition = () => ({
  name: "Two prompts", version: 1, baseline_run_id: "run", checkpoint_id: "cp", arms: [], repetitions: 1,
  eval_suite_id: "suite",
  variables: [{ variable_id: "v", target_identifier: "system", name: "prompt", type: "prompt", description: "", values: ["v1"] }],
  budget: { max_cost_usd: 1, max_trials: 10, max_model_calls: 20, max_duration_ms: 60000 },
  winner_policy: { type: "HIGHEST_SCORE_UNDER_BUDGET", hard_gates: [], target_metric: "task_success" },
  content_hash: "h", status: "DRAFT",
});

describe.each(backends)("campaigns and the command line on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let dir: string;
  beforeEach(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    dir = await mkdtemp(join(tmpdir(), "s32-"));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    if (unavailable(postgres)) return;
    await rm(dir, { recursive: true });
    await stopBackend(server, postgres);
  });

  only("shows one campaign under the current and the deprecated name", async () => {
    const [first, second] = [unique("campaign"), unique("experiment")];
    expect(await call(campaignsPost, "/api/evaluation-campaigns", { campaign_id: first, ...definition() })).toMatchObject({ status: 201, body: { campaign: { campaign_id: first } } });
    expect(await call(experimentsPost, "/api/experiments", { experiment_id: second, ...definition() })).toMatchObject({ status: 201, body: { experiment: { experiment_id: second } } });

    const { body: now } = await call<{ campaigns: Array<Record<string, unknown>> }>(campaignsGet, "/api/evaluation-campaigns");
    const { body: old } = await call<{ experiments: Array<Record<string, unknown>> }>(experimentsGet, "/api/experiments");
    for (const id of [first, second]) {
      const campaign = now.campaigns.find((c) => c["campaign_id"] === id)!;
      expect(campaign).not.toHaveProperty("experiment_id");
      const { campaign_id, ...rest } = campaign;
      expect(old.experiments.find((e) => e["experiment_id"] === id)).toEqual({ experiment_id: campaign_id, ...rest });
    }
    const read = await campaignGet(request(`/api/evaluation-campaigns/${second}`, OWNER) as never, { params: Promise.resolve({ campaignId: second }) } as never);
    expect((await read.json()).campaign.campaign_id).toBe(second);
    expect(read.headers.get("deprecation")).toBeNull();
    const alias = await experimentGet(request(`/api/experiments/${first}`, OWNER) as never, { params: Promise.resolve({ experimentId: first }) } as never);
    expect((await alias.json()).experiment.experiment_id).toBe(first);
    expect(alias.headers.get("deprecation")).toMatch(/^@\d+$/);
    expect(alias.headers.get("link")).toContain("/api/evaluation-campaigns");
  });

  only("plans without storing, and names what is wrong with a definition", async () => {
    const id = unique("plan");
    expect(await call(campaignPlan, "/api/evaluation-campaigns/plan", { campaign_id: id, ...definition() })).toMatchObject({ status: 200, body: { plan: { valid: true } } });
    expect(JSON.stringify((await call(campaignsGet, "/api/evaluation-campaigns")).body)).not.toContain(id);
    const bad = await call(campaignsPost, "/api/evaluation-campaigns", { name: "x" });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain("campaign_id");
  });

  only("the command line gives the decision that HTTP gives, with its exit code", async () => {
    const set = await datasetProject(unique("p"));
    const printed: string[] = [];
    for (const method of ["log", "error"] as const) vi.spyOn(console, method).mockImplementation((text) => void printed.push(String(text)));
    const cli = async (severities: Record<string, string>, ...more: string[]) => {
      const case_runs = await set.candidate(severities);
      const file = join(dir, "runs.json");
      await writeFile(file, JSON.stringify(Object.fromEntries(case_runs.map((c) => [c.case_id, c.run_id]))));
      printed.length = 0;
      return { code: await runGateCli(["gate", "--cases", file, "--baseline", set.baselineId, ...more]), case_runs };
    };
    const passed = await cli({ a: "high", b: "low" }, "--json");
    expect(passed.code).toBe(0);
    const artifact = JSON.parse(printed.join("\n"));
    expect((await gate({ baseline_id: set.baselineId, case_runs: passed.case_runs })).body).toMatchObject({ repeated: true, gate_id: artifact.gate_id, exit_code: 0 });
    expect((await readGate(artifact.gate_id)).body).toMatchObject({ current: true, authorizes_release: true });

    expect((await cli({ a: "low", b: "low" })).code).toBe(1);
    expect((await cli({ a: "high" })).code).toBe(2);
    expect((await cli({ a: "high", b: "low" }, "--policy", "unknown@1")).code).toBe(3);

    const policy = join(dir, "policy.json");
    await writeFile(policy, JSON.stringify({ policy_id: unique("policy"), name: "file", require_suite_pass: true }));
    expect((await cli({ a: "high", b: "low" }, "--policy", policy)).code).toBe(0);
    expect(await runGateCli(["gate", "run", "--baseline", "no-such-baseline"])).toBe(3);
  });

  only("a passing decision with warnings makes a release candidate, as its exit code says", async () => {
    const set = await datasetProject(unique("p"));
    const { body } = await gate({ baseline_id: set.baselineId, case_runs: await set.candidate({ a: "high", b: "low" }) });
    const persistence = await import("@/lib/core/regression/persistence");
    const stored = (await persistence.getRegressionGateResult(body.gate_id))!;
    await persistence.saveRegressionGateResult({ ...stored, status: "WARN" });
    expect(await call(releases, "/api/releases", { release_version: unique("v"), agent_id: "agent", baseline_id: set.baselineId, gate_result_id: body.gate_id }))
      .toMatchObject({ status: 201, body: { releaseEvidence: { status: "CANDIDATE", regression_gate_status: "WARN" } } });
  });
});
