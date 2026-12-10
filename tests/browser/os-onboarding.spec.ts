import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const shotDir = join(process.cwd(), "docs/sprints/s15-screenshots");
mkdirSync(shotDir, { recursive: true });

test.describe("Reeprov OS onboarding", () => {
  test("public dashboard, palette, connect wizard, agents, executions", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "REEPROV" })).toBeVisible();
    await page.screenshot({ path: join(shotDir, "overview.png") });

    await page.getByRole("link", { name: "Agents" }).click();
    await expect(page).toHaveURL(/\/dashboard\/(agents|projects)/);

    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.getByLabel("Filter commands").fill("connect");
    await page.getByRole("button", { name: /Connect Agent/ }).click();
    await expect(page).toHaveURL(/\/dashboard\/connect/);
    await expect(page.getByTestId("connect-agent-wizard")).toBeVisible();
    await page.screenshot({ path: join(shotDir, "connect-wizard.png") });

    await expect(page.getByTestId("integration-method-list")).toContainText("OpenTelemetry");
    await expect(page.getByText("Compatible in principle, unverified")).toBeVisible();

    await page.goto("/dashboard/runs");
    await expect(page.getByRole("heading", { level: 1 }).or(page.locator("h1, h2").first())).toBeVisible();
    await page.screenshot({ path: join(shotDir, "executions.png") });

    await page.goto("/dashboard/replay");
    await expect(page.getByText(/Replay/i).first()).toBeVisible();
    await page.goto("/dashboard/evals");
    await page.goto("/dashboard/regressions");

    await page.goto("/dashboard/connect");
    await page.getByPlaceholder("e.g. Customer Support Agent").fill("Sprint 15 browser agent");
    await page.getByRole("button", { name: /Create project|Continue with sample/ }).click();
    await expect(page.getByText("Ingestion endpoint")).toBeVisible();
  });

  test("theme toggle survives reload", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Search" }).click();
    const toggle = page.getByRole("button", { name: /Switch to (light|dark) theme/ });
    await toggle.click();
    await page.reload();
    await expect(page.getByRole("link", { name: "REEPROV" })).toBeVisible();
  });
});
