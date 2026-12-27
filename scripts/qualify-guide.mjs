#!/usr/bin/env node
/**
 * Runs the commands of docs/developer-guide.md as they are written, in order, in
 * one shell with an empty home directory. The words behind ```bash say how:
 *
 *   server     starts a server, in the background, in place of the one before
 *   postgres   only with GUIDE_DATABASE_URL, a disposable database
 *   build      builds the packages. Skipped: this script gets them from dist/release
 *   docker     only with GUIDE_DOCKER=1, in place of all other blocks
 *
 * Uses port 3000, as the guide does.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import console from "node:console";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cleanEnv, root } from "./lib/studio-server.mjs";

const database = process.env.GUIDE_DATABASE_URL;
const docker = process.env.GUIDE_DOCKER === "1";
const guide = await readFile(join(root, "docs/developer-guide.md"), "utf8");
const blocks = [...guide.matchAll(/^```bash([^\n]*)\n([\s\S]*?)^```$/gm)].map((m, i) => ({ number: i + 1, flags: m[1].trim().split(/\s+/).filter(Boolean), code: m[2] }));
const wanted = blocks.filter(({ flags }) => docker ? flags.includes("docker") : !flags.includes("docker") && !flags.includes("build") && (database || !flags.includes("postgres")));
assert.ok(wanted.length >= (docker ? 1 : 12), "The guide lost its commands.");

const home = await mkdtemp(join(tmpdir(), "reeprov-guide-"));
const waiting = "timeout 60 bash -c 'until curl -sf http://127.0.0.1:3000/api/health > /dev/null; do sleep 0.3; done'";
const STOP = `if [ -n "\${SERVER:-}" ]; then kill -- -"$SERVER"; wait "$SERVER" 2>/dev/null || true; fi`;
const script = [
  "set -euo pipefail", "set -m", `trap '${STOP}' EXIT`,
  ...wanted.flatMap(({ number, flags, code }) => [
    `echo "── block ${number}${flags.length ? ` (${flags.join(", ")})` : ""}"`,
    ...(flags.includes("server") ? [STOP, `( ${code}\n) >> "$HOME/server.log" 2>&1 &`, "SERVER=$!", waiting] : [code]),
  ]),
  ...(docker ? [waiting, `test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/runs)" = 401`, `curl -sS --fail-with-body http://127.0.0.1:3000/api/contracts -H "x-reeprov-key: $REEPROV_ACCESS_KEY" > /dev/null`, "docker compose down"] : []),
  'echo "── end"',
].join("\n");
await writeFile(join(home, "guide.sh"), script);
if (docker) await symlink(root, join(home, "Reeprov"));

assert.ok(!(await globalThis.fetch("http://127.0.0.1:3000/api/health").then(() => true, () => false)), "Port 3000 is in use.");
const shell = spawn("bash", ["guide.sh"], {
  cwd: home, stdio: ["ignore", "pipe", "pipe"],
  env: cleanEnv({ HOME: home, REEPROV_DIST: join(root, "dist/release"), npm_config_cache: process.env.npm_config_cache ?? join(process.env.HOME, ".npm"), ...(docker ? { DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? join(process.env.HOME, ".docker") } : {}), ...(database ? { MY_DATABASE: database } : {}) }),
});
let output = "";
for (const stream of [shell.stdout, shell.stderr]) stream.on("data", (text) => { output += text; if (process.env.GUIDE_VERBOSE) process.stdout.write(text); });
const code = await new Promise((done) => shell.once("close", done));

let failure = code === 0 && output.includes("── end") ? "" : `exit code ${code}`;
if (!failure && !docker) {
  // The words of the guide about what happens.
  for (const expected of ["refused with 1", "PASS", "over-limit: completed, evidence finished", "regressed #2: FAILED", "fixed #2: PASSED"]) {
    if (!output.includes(expected)) failure ||= `"${expected}" is not in the output`;
  }
}
if (failure) console.error(output.replaceAll(/ree_\w+/g, "ree_…").split("\n").slice(-60).join("\n"), "\n", (await readFile(join(home, "server.log"), "utf8").catch(() => "")).split("\n").slice(-20).join("\n"));
await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`Developer guide: ${failure ? `fail (${failure})` : "pass"} (${wanted.length} of ${blocks.length} blocks${database ? ", with PostgreSQL" : ""})`);
if (failure) process.exitCode = 1;
