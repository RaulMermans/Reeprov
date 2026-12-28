import { expect, test } from "@playwright/test";

/** The policy has to stop foreign scripts without breaking any page of Studio. */
test("every page of Studio works under its content security policy, which refuses a foreign script", async ({ page }) => {
  const refused: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) refused.push(`${page.url()}: ${message.text()}`);
  });
  for (const path of ["", "/connect", "/runs", "/agents", "/investigations", "/campaigns", "/evals", "/regressions", "/replay", "/projects", "/settings", "/scanner", "/workflows", "/integrations", "/reports"]) {
    const response = await page.goto(`/dashboard${path}`);
    expect(response?.headers()["content-security-policy"], path).toContain("frame-ancestors 'none'");
    await expect(page.getByRole("heading").first()).toBeVisible();
  }
  expect(refused).toEqual([]);

  const blocked = page.waitForEvent("console", (message) => /Content Security Policy/i.test(message.text()));
  await page.evaluate(() => document.head.append(Object.assign(document.createElement("script"), { src: "https://example.com/x.js" })));
  await blocked;
});
