/** What the qualification scripts share: a production server of their own and its API. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

const windows = process.platform === "win32";

/** npm as a program and first arguments: on Windows `npm` is a script that only a shell can start. */
export const npm = process.env.npm_execpath?.endsWith(".js") ? [process.execPath, process.env.npm_execpath] : [windows ? "npm.cmd" : "npm"];
/** The Python on PATH, and the programs of a virtual environment. */
export const python = windows ? "python" : "python3";
export const venvPython = (directory) => join(directory, windows ? "Scripts/python.exe" : "bin/python");

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Environment without the caller's Reeprov or database settings. */
export function cleanEnv(extra) {
  const inherited = Object.entries(process.env).filter(([name]) => !/^(REEPROV|AGENTPULSE|TRIAGE|OTEL)_|^DATABASE_URL$/.test(name));
  return { ...Object.fromEntries(inherited), ...extra };
}

/** The TypeScript SDK of this repository as npm would publish it. Returns the tarball. */
export async function packTypescriptSdk(directory) {
  await cp(join(root, "packages/client-typescript"), directory, {
    recursive: true,
    filter: (path) => !/client-typescript[\\/](node_modules|dist)|\.tgz$/.test(path),
  });
  await exec(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", directory, "--typeRoots", join(root, "node_modules/@types")]);
  const { stdout } = await exec(npm[0], [...npm.slice(1), "pack", "--silent", "--ignore-scripts"], { cwd: directory });
  return join(directory, stdout.trim());
}

/**
 * A production server in self_hosted mode, started by the shipped launcher: the
 * build of this repository (needs `npm run build`) or, with REEPROV_INSTALLED,
 * the package that npm installed into that directory.
 */
export class StudioServer {
  /** `checkout` starts the build of another checkout, such as an earlier release; `installed` a package that is installed there. */
  constructor({ accessKey, store, databaseUrl, checkout, installed, verbose = false }) {
    Object.assign(this, { accessKey, store, databaseUrl, checkout, installed, verbose, url: "" });
  }

  /** `env` adds variables for this start only. */
  async start(env = {}) {
    const port = await freePort();
    this.url = `http://127.0.0.1:${port}`;
    const installed = this.installed ?? (this.checkout ? undefined : process.env.REEPROV_INSTALLED);
    // 0.1.0-beta.1 starts its script with tsx.
    const shipped = existsSync(join(this.checkout ?? root, "bin/start-reeprov.mjs")) ? ["bin/start-reeprov.mjs"] : ["node_modules/tsx/dist/cli.mjs", "scripts/start-reeprov.ts"];
    this.process = spawn(process.execPath, installed ? [join(installed, "node_modules/reeprov/bin/reeprov.mjs"), "start"] : shipped, {
      // An installed server has to work from any directory.
      cwd: installed ? tmpdir() : this.checkout ?? root,
      env: cleanEnv({
        REEPROV_MODE: "self_hosted",
        REEPROV_HOST: "127.0.0.1",
        REEPROV_PORT: String(port),
        REEPROV_ACCESS_KEY: this.accessKey,
        REEPROV_STORE_DIR: this.store,
        REEPROV_HOME: this.store,
        ...(this.databaseUrl ? { DATABASE_URL: this.databaseUrl } : {}),
        ...env,
      }),
      stdio: ["ignore", "ignore", this.verbose ? "inherit" : "ignore"],
      detached: !windows,
      windowsHide: true,
    });
    for (let i = 0; i < 120; i++) {
      if (await globalThis.fetch(`${this.url}/api/health`).then((r) => r.ok, () => false)) return;
      await sleep(250);
    }
    throw new Error("The server did not start.");
  }

  /** Kills the server's process group, as a crash would. */
  async kill() {
    const server = this.process;
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = new Promise((resolve) => server.once("exit", resolve));
    try {
      if (windows) await exec("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
      else process.kill(-server.pid, "SIGKILL");
    } catch {
      return;
    }
    await exited;
  }

  /** Resolves when the server has stopped answering, for a server that kills itself. */
  async stopped() {
    for (let i = 0; i < 200; i++) {
      if (!(await globalThis.fetch(`${this.url}/api/health`).then(() => true, () => false))) return this.kill();
      await sleep(50);
    }
    throw new Error("The server is still answering.");
  }

  async api(method, path, body, key = this.accessKey, headers = {}) {
    const res = await globalThis.fetch(`${this.url}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(key ? { "x-reeprov-key": key } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  async ok(method, path, body) {
    const res = await this.api(method, path, body);
    assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.body).slice(0, 500)}`);
    return res.body;
  }
}
