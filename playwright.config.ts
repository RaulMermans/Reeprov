import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const playwrightStore = mkdtempSync(join(tmpdir(), "reeprov-playwright-"));

export default defineConfig({
  testDir: "tests/browser",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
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
        command:
          "mkdir -p .next/standalone/.next && cp -R .next/static .next/standalone/.next/static && HOSTNAME=127.0.0.1 PORT=3015 node .next/standalone/server.js",
        url: "http://127.0.0.1:3015/api/health",
        reuseExistingServer: false,
        timeout: 120_000,
        env: {
          ...process.env,
          PORT: "3015",
          HOSTNAME: "127.0.0.1",
          REEPROV_STORE_DIR: playwrightStore,
          AGENTPULSE_STORE_DIR: playwrightStore,
        },
      },
});
