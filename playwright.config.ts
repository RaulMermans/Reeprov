import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/browser",
  timeout: 60_000,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: process.env["PLAYWRIGHT_BASE_URL"] ?? "http://127.0.0.1:3015",
    screenshot: "only-on-failure",
  },
  webServer: process.env["PLAYWRIGHT_BASE_URL"]
    ? undefined
    : {
        command: "npx next start --hostname 127.0.0.1 --port 3015",
        url: "http://127.0.0.1:3015/api/health",
        reuseExistingServer: !process.env["CI"],
        timeout: 120_000,
      },
});
