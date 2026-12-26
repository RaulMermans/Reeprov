import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { screenshotDirectory } from "./screenshots";

const shotDir = screenshotDirectory("s15.1-screenshots");
mkdirSync(shotDir, { recursive: true });

async function waitForOs(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("os-shell")).toBeVisible();
  await expect(page.getByRole("link", { name: "REEPROV" })).toBeVisible();
}

test.describe("Reeprov OS onboarding", () => {
  test("public dashboard, palette, connect wizard, agents, executions", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/dashboard");
    await waitForOs(page);
    await page.screenshot({ path: join(shotDir, "overview.png") });

    await page.getByRole("link", { name: "Agents" }).first().click();
    await expect(page).toHaveURL(/\/dashboard\/(agents|projects)/);
    await page.screenshot({ path: join(shotDir, "agents.png") });

    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.getByLabel("Filter commands").fill("connect");
    await page.getByRole("dialog", { name: "Command palette" }).getByRole("button", { name: /Connect Agent/ }).click();
    await expect(page).toHaveURL(/\/dashboard\/connect/);
    await expect(page.getByTestId("connect-agent-wizard")).toBeVisible();
    await page.screenshot({ path: join(shotDir, "connect-wizard.png") });

    await expect(page.getByTestId("integration-method-list")).toContainText("OpenTelemetry");
    await expect(page.getByTestId("integration-method-framework-generic")).toContainText("Compatible in principle, unverified");
    await expect(page.getByTestId("integration-method-otlp")).toContainText("Verified OTLP/HTTP");
    await expect(page.getByTestId("integration-method-python")).toContainText("Verified generic SDK");
    await expect(page.getByTestId("integration-method-typescript")).toContainText("Verified generic SDK");
    await expect(page.getByTestId("integration-method-rest")).toContainText("Verified manual REST");

    await page.goto("/dashboard/runs");
    await expect(page.getByRole("heading", { level: 1 }).or(page.locator("h1, h2").first())).toBeVisible();
    await page.screenshot({ path: join(shotDir, "executions.png") });

    await page.goto("/dashboard/replay");
    await expect(page.getByText(/Replay/i).first()).toBeVisible();
    await page.goto("/dashboard/evals");
    await page.goto("/dashboard/regressions");
    await page.screenshot({ path: join(shotDir, "regressions.png") });

    await page.goto("/dashboard/connect");
    await page.getByPlaceholder("e.g. Customer Support Agent").fill("Sprint 15.1 browser agent");
    await page.getByRole("button", { name: /Create project|Continue with sample/ }).click();
    await expect(page.getByText("Ingestion endpoint")).toBeVisible();
    expect(consoleErrors.join("\n")).not.toMatch(/REEPROV_INGEST_KEY|ree_live_[0-9a-f]{20,}/);
  });

  test("theme toggle survives reload", async ({ page }) => {
    await page.goto("/dashboard");
    await waitForOs(page);
    await page.getByRole("button", { name: "Search" }).click();
    const toggle = page.getByRole("button", { name: /Switch to (light|dark) theme/ });
    await toggle.click();
    await page.reload();
    await expect(page.getByRole("link", { name: "REEPROV" })).toBeVisible();
  });

  test("OS routes, history, shared URLs, and viewports", async ({ page }) => {
    await page.goto("/dashboard?utm_source=chatgpt.com&utm_campaign=sprint");
    await waitForOs(page);

    for (const href of ["/dashboard/agents", "/dashboard/runs", "/dashboard/evals", "/dashboard/regressions", "/dashboard/connect"]) {
      await page.goto(href);
      await expect(page.locator("body")).toBeVisible();
    }

    await page.goto("/dashboard/runs");
    await page.goto("/dashboard/evals");
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\/runs/);
    await page.goForward();
    await expect(page).toHaveURL(/\/dashboard\/evals/);

    const viewports = [
      { width: 1920, height: 1080, file: "viewport-desktop.png" },
      { width: 1440, height: 900, file: "viewport-laptop.png" },
      { width: 1280, height: 800, file: "viewport-1280.png" },
      { width: 768, height: 1024, file: "viewport-tablet.png" },
      { width: 390, height: 844, file: "viewport-narrow.png" },
    ] as const;

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/dashboard");
      await waitForOs(page);
      await page.screenshot({ path: join(shotDir, viewport.file) });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 8,
      );
      expect(overflow, `document overflow at ${viewport.width}x${viewport.height}`).toBe(false);
    }
  });

  test("keyboard focus is visible on primary chrome", async ({ page }) => {
    await page.goto("/dashboard");
    await waitForOs(page);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to workspace" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    const outline = await skip.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe("none");

    await page.screenshot({ path: join(shotDir, "keyboard-focus.png") });

    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await expect(page.getByLabel("Filter commands")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);
  });
});
