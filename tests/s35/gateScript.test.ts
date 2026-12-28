import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** macOS keeps temporary files behind a link, and so do some self-hosted CI runners. Found there by the lifecycle campaign. */
describe("the gate script never says 0 without a decision", () => {
  const work = mkdtempSync(join(tmpdir(), "reeprov-gate-link-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));
  const real = join(work, "real");
  mkdirSync(real);
  copyFileSync(join(process.cwd(), "integrations/ci/reeprov-gate.mjs"), join(real, "reeprov-gate.mjs"));
  symlinkSync(real, join(work, "directory"), "junction");
  const start = (path: string) => spawnSync(process.execPath, [path, "--url", "http://127.0.0.1:9", "--baseline", "b", "--run", "r", "--timeout", "1", "--json"], { encoding: "utf8", timeout: 20_000 });

  it.each(["real", "directory"])("started through the %s path", (path) => {
    const { status, stdout } = start(join(work, path, "reeprov-gate.mjs"));
    expect(status).toBe(3);
    expect(JSON.parse(stdout)).toMatchObject({ status: "NO_DECISION", error: { code: "unreachable" } });
  }, 25_000);

  it.skipIf(process.platform === "win32")("started through a link to the file", () => {
    symlinkSync(join(real, "reeprov-gate.mjs"), join(work, "gate.mjs"));
    expect(start(join(work, "gate.mjs")).status).toBe(3);
  }, 25_000);
});
