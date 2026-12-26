import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateLauncherConfig } from "@/scripts/start-reeprov";
import { useTempStore } from "./helpers";

describe("command line", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  beforeEach(async () => { ({ dir, cleanup } = await useTempStore()); });
  afterEach(() => cleanup());

  it("runs from an agent's own directory", () => {
    const result = spawnSync(process.execPath, [join(process.cwd(), "bin/reeprov.mjs"), "baseline", "list", "--json"], {
      cwd: dir, env: { ...process.env }, encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([]);
  }, 30_000);

  it("does not take a host name that starts with 127 for a loopback address", () => {
    const config = { mode: "personal_local" as const, host: "127.example.com", port: 3000, isDev: false, extraArgs: [] };
    expect(validateLauncherConfig(config, {} as NodeJS.ProcessEnv).valid).toBe(false);
  });
});
