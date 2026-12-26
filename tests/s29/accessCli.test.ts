/** Runner keys and storage maintenance on the command line. The journeys against a server are in scripts/qualify-replay.mjs. */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const exec = promisify(execFile);
let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "s29-cli-")); });
afterAll(() => rm(dir, { recursive: true, force: true }));

async function cli(...args: string[]) {
  const env = { ...process.env, REEPROV_STORE_DIR: join(dir, "store"), REEPROV_HOME: join(dir, "store") } as NodeJS.ProcessEnv;
  delete env["DATABASE_URL"];
  return exec(process.execPath, [join(process.cwd(), "bin/reeprov.mjs"), ...args], { cwd: dir, env })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
}

describe("reeprov runner-key and storage", () => {
  it("creates a private key that only its owner can read, prints the public one, and overwrites nothing", async () => {
    const path = join(dir, "runner.pem");
    const made = await cli("runner-key", "create", "--out", path);
    expect(made.code, made.stderr).toBe(0);
    const { key_id, public_key } = JSON.parse(made.stdout) as { key_id: string; public_key: string };
    expect(made.stdout).not.toContain("PRIVATE");
    expect(public_key).toContain("BEGIN PUBLIC KEY");
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    const [again, shown, imported] = await Promise.all([
      cli("runner-key", "create", "--out", path), cli("runner-key", "show", "--key", path), cli("runner-key", "import", "--from", path, "--out", join(dir, "copy.pem")),
    ]);
    expect(again.code).not.toBe(0);
    expect(again.stderr).toContain("already exists");
    for (const other of [shown, imported]) expect(JSON.parse(other.stdout)).toEqual({ key_id, public_key });
    expect(await readFile(join(dir, "copy.pem"), "utf8")).toBe(await readFile(path, "utf8"));
  }, 30_000);

  it("reports damage with exit code 1, and deletes nothing unless told to", async () => {
    await mkdir(join(dir, "store", "runs"), { recursive: true });
    const damaged = join(dir, "store", "runs", "run-x.canonical.json");
    await writeFile(damaged, "{");
    const [verify, gc, wrong] = await Promise.all([cli("storage", "verify"), cli("storage", "gc"), cli("storage", "clean")]);
    expect(verify.code).toBe(1);
    expect(JSON.parse(verify.stdout)).toMatchObject({ backend: "files", problems: [{ kind: "DAMAGED_RECORD", run_id: "run-x" }] });
    expect(gc.code, gc.stderr).toBe(0);
    expect(JSON.parse(gc.stdout)).toMatchObject({ applied: false });
    expect(wrong.code).toBe(2);
    const quarantine = await cli("storage", "quarantine", "--run", "run-x");
    expect(quarantine.code, quarantine.stderr).toBe(0);
    expect((await cli("storage", "verify")).code).toBe(0);
  }, 30_000);
});
