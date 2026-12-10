import { test, expect } from "@playwright/test";

const demoUrl = process.env["PLAYWRIGHT_DEMO_BASE_URL"];

test.describe("Hosted read-only demo gateway", () => {
  test.skip(!demoUrl, "Set PLAYWRIGHT_DEMO_BASE_URL to a running read-only gateway");

  test("opens without a password and blocks operational mutations", async ({ page, request }) => {
    const origin = demoUrl as string;
    await page.goto(`${origin}/dashboard`);
    await expect(page.getByTestId("os-shell")).toBeVisible();
    await expect(page.getByText(/Public demonstration/i)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Workspace navigation" })).toBeVisible();

    await page.goto(`${origin}/dashboard/agents`);
    await expect(page.locator("body")).toBeVisible();
    await page.goto(`${origin}/dashboard/runs`);
    await expect(page.locator("body")).toBeVisible();
    await page.goto(`${origin}/dashboard/evals`);
    await page.goto(`${origin}/dashboard/regressions`);
    await page.goto(`${origin}/dashboard/connect`);
    await expect(page.getByTestId("public-connect-notice")).toBeVisible();
    await expect(page.getByTestId("connect-demo-banner")).toBeVisible();
    await expect(page.getByTestId("project-ingest-key")).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/dashboard`);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 8,
    );
    expect(overflow).toBe(false);

    const blocked = await Promise.all([
      request.post(`${origin}/api/projects`, { data: {} }),
      request.post(`${origin}/api/projects/demo-support-agent/ingest-key`),
      request.post(`${origin}/api/runs/start`, { data: {} }),
      request.post(`${origin}/api/runs/compare`, { data: {} }),
    ]);
    for (const res of blocked) {
      expect(res.status(), res.url()).toBe(405);
    }
  });
});
