import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { screenshotDirectory } from "./screenshots";

const shotDir = screenshotDirectory("s15.1-screenshots");
mkdirSync(shotDir, { recursive: true });

function ingestOnce(env: NodeJS.ProcessEnv) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("node", ["examples/connect/http-agent/ingest.mjs"], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("close", (code) => {
      if (code === 0) resolve(stdout.trim().split("\n").filter(Boolean).at(-1) ?? "");
      else reject(new Error(stderr || stdout || `ingest exit ${code}`));
    });
  });
}

test.describe("Connect Agent acceptance", () => {
  test("canonical wizard, honest methods, first-run ingest, open execution", async ({ page, baseURL }) => {
    await page.goto("/dashboard/connect");
    await expect(page.getByTestId("connect-agent-wizard")).toBeVisible();
    await expect(page.getByTestId("integration-method-list")).toContainText("Python");
    await expect(page.getByTestId("integration-method-list")).toContainText("TypeScript");
    await expect(page.getByTestId("integration-method-list")).toContainText("REST");
    await expect(page.getByTestId("integration-method-list")).toContainText("OpenTelemetry");
    await expect(page.getByTestId("integration-method-framework-generic")).toContainText("Compatible in principle, unverified");
    await expect(page.getByTestId("integration-method-otlp")).toContainText("Verified OTLP/HTTP");
    await expect(page.getByTestId("integration-method-framework-generic")).toContainText("not a live onboarding path");

    await page.getByPlaceholder("e.g. Customer Support Agent").fill("Browser qualify REST");
    await page.getByRole("button", { name: "REST / any language" }).click();
    await page.getByRole("button", { name: /Create project and continue/ }).click();
    await expect(page.getByText("Ingestion endpoint")).toBeVisible();
    const key = await page.getByTestId("project-ingest-key").inputValue();
    expect(key).toMatch(/^ree_live_/);
    expect(key).not.toContain("not_issued");

    await page.getByRole("button", { name: "Instrumentation" }).click();
    await expect(page.getByText("/api/runs/start")).toBeVisible();
    await page.getByRole("button", { name: "Capture first execution" }).click();
    await expect(page.getByText(/Awaiting first execution|Configuration ready/)).toBeVisible();

    const runId = await ingestOnce({
      REEPROV_URL: baseURL ?? "http://127.0.0.1:3015",
      REEPROV_INGEST_KEY: key,
      REEPROV_PROJECT_ID: "browser-qualify-rest",
    });
    await expect(page.getByTestId("first-run-id")).toContainText(runId, { timeout: 20_000 });
    await page.getByRole("button", { name: "Validate" }).click();
    await expect(page.getByTestId("first-run-captured")).toBeVisible();
    await expect(page.getByTestId("validated-run-id")).toHaveText(runId);
    await page.screenshot({ path: join(shotDir, "connect-captured.png") });
    await page.getByRole("link", { name: "Open execution" }).click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/runs/${runId}`));
    await page.screenshot({ path: join(shotDir, "execution-open.png") });
  });

  test("back from capture cancels waiting without completing", async ({ page }) => {
    await page.goto("/dashboard/connect");
    await page.getByPlaceholder("e.g. Customer Support Agent").fill("Cancel poll agent");
    await page.getByRole("button", { name: /Create project and continue/ }).click();
    await expect(page.getByText("Ingestion endpoint")).toBeVisible();
    await page.getByRole("button", { name: "Instrumentation" }).click();
    await page.getByRole("button", { name: "Capture first execution" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByText("Minimal working example")).toBeVisible();
    await expect(page.getByTestId("first-run-id")).toHaveCount(0);
  });
});
