import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { screenshotDirectory } from "./screenshots";

const shotDir = screenshotDirectory("s19-screenshots");
mkdirSync(shotDir, { recursive: true });

const viewports = [
  { name: "1920", width: 1920, height: 1080 },
  { name: "1440", width: 1440, height: 900 },
  { name: "1280", width: 1280, height: 800 },
  { name: "768", width: 768, height: 1024 },
  { name: "390", width: 390, height: 844 },
] as const;

test.describe("Sprint 19 product surfaces", () => {
  test("overview, agents, connect, executions, investigations", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await expect(page.getByTestId("os-shell")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => document.activeElement?.tagName);
    expect(focused).toBeTruthy();
    await page.screenshot({ path: join(shotDir, "01-overview.png"), fullPage: true });

    await page.goto("/dashboard/agents");
    await page.screenshot({ path: join(shotDir, "02-agents.png"), fullPage: true });

    await page.goto("/dashboard/connect");
    await expect(page.getByTestId("connect-agent-wizard")).toBeVisible();
    await page.screenshot({ path: join(shotDir, "03-connect.png"), fullPage: true });

    await page.goto("/dashboard/runs");
    await page.screenshot({ path: join(shotDir, "04-executions.png"), fullPage: true });

    await page.goto("/dashboard/investigations");
    await expect(page.getByRole("heading", { name: /Investigation/i })).toBeVisible();
    await page.screenshot({ path: join(shotDir, "05-investigations.png"), fullPage: true });

    await page.goto("/dashboard/replay");
    await page.screenshot({ path: join(shotDir, "06-replay.png"), fullPage: true });

    await page.goto("/dashboard/evals");
    await page.screenshot({ path: join(shotDir, "09-evaluations.png"), fullPage: true });

    await page.goto("/dashboard/regressions");
    await page.screenshot({ path: join(shotDir, "10-regressions.png"), fullPage: true });
  });

  for (const vp of viewports) {
    test(`overview does not overflow at ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/dashboard");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 8,
      );
      expect(overflow).toBe(false);
    });
  }
});
