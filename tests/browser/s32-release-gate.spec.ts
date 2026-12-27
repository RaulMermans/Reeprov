import { expect, test } from "@playwright/test";

test("campaigns have their own name, and the old address leads there", async ({ page }) => {
  await page.goto("/dashboard/experiments");
  await expect(page).toHaveURL(/\/dashboard\/campaigns/);
  await expect(page.getByRole("heading", { name: /evaluation campaigns/i }).first()).toBeVisible();
});

test("the release gate shows what a pipeline was told: the decision, its reasons and the exit code", async ({ page, request }) => {
  const id = `gate-${Date.now().toString(36)}`;
  const post = async (path: string, data: unknown, key?: string) => {
    const response = await request.post(path, { data, headers: key ? { "x-reeprov-key": key } : {} });
    expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
    return response.json();
  };
  const { rawIngestKey } = await post("/api/projects", { id, name: id });
  const run = async (name: string, ok: boolean) => {
    const run_id = `${id}-${name}`;
    await post("/api/runs/start", { run_id, project_id: id, project_name: id, workflow_id: "w", workflow_name: "w", summary: name }, rawIngestKey);
    await post("/api/runs/complete", { run_id, summary: "done", output: { ok } }, rawIngestKey);
    return run_id;
  };
  await post("/api/evals/suites", {
    suite_id: id, name: "Checks", version: 1, project_id: id, pass_policy: { mode: "ALL_REQUIRED_PASS" },
    definitions: [{
      eval_definition_id: "ok", name: "Is ok", version: 1, family: "task_success", target_scope: "RUN", grader_type: "deterministic",
      severity: "critical", evidence_requirements: ["final_outcome"], grader_config: { type: "EXACT_MATCH", field: "evidence.final_outcome.payload.ok", expected: true },
    }],
  });
  const { baseline } = await post("/api/baselines", { project_id: id, eval_suite_id: id, eval_suite_version: 1, run_id: await run("good", true) });
  const decision = await post("/api/regressions/gate", { baseline_id: baseline.baseline_id, candidate_run_id: await run("bad", false) });
  expect(decision).toMatchObject({ status: "FAIL", exit_code: 1 });

  await page.goto("/dashboard/regressions");
  await expect(page.getByText("CRITICAL_FAILURE").first()).toBeVisible();
  await expect(page.getByText(/exit code:?\s*1/i).first()).toBeVisible();
  await expect(page.getByText(`${id}@1`).first()).toBeVisible();
});
