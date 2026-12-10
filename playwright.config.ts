import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const playwrightStore = mkdtempSync(join(tmpdir(), "reeprov-playwright-"));

export default defineConfig({
  testDir: "tests/browser",
  timeout: 60_000,
  fullyParallel: false,
  retries: 0,
  reporter: process.env["CI"]
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"]],
  use: {
    baseURL: process.env["PLAYWRIGHT_BASE_URL"] ?? "http://127.0.0.1:3015",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  webServer: process.env["PLAYWRIGHT_BASE_URL"]
    ? undefined
    : {
        command: "npx next start --hostname 127.0.0.1 --port 3015",
        url: "http://127.0.0.1:3015/api/health",
        reuseExistingServer: !process.env["CI"],
        timeout: 120_000,
        env: {
          ...process.env,
          PORT: "3015",
          REEPROV_STORE_DIR: playwrightStore,
        },
      },
});
