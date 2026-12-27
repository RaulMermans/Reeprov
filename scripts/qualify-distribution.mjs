#!/usr/bin/env node
/**
 * Distribution qualification: installs what `build-distribution.mjs` built, in
 * directories that have nothing else, and uses it as a stranger would.
 *
 * The server and the CLI come from their npm package, the SDKs from theirs, and
 * the server runs from an unrelated directory. Dependencies come from npm.
 *
 * DIST_DATABASE_URL uses PostgreSQL. DIST_EVIDENCE writes the results to that
 * file. DIST_KEEP writes the directory with the installed server to that file
 * and keeps it, for `REEPROV_INSTALLED=… npm run test:release-gate`.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { StudioServer, cleanEnv, root } from "./lib/studio-server.mjs";

const dist = join(root, "dist/release");
const databaseUrl = process.env.DIST_DATABASE_URL;
const stamp = `${Date.now().toString(36)}${process.pid}`;
const accessKey = `owner-${stamp}`;
const work = await mkdtemp(join(tmpdir(), "reeprov-install-"));
const server = join(work, "server");
const steps = [];
const manifest = JSON.parse(await readFile(join(dist, "manifest.json"), "utf8"));
const artifact = (pattern) => {
  const found = manifest.artifacts.filter((a) => pattern.test(a.file));
  assert.equal(found.length, 1, String(pattern));
  return join(dist, found[0].file);
};
const files = {
  server: artifact(/^reeprov-\d.*\.tgz$/), typescript: artifact(/^reeprov-client-.*\.tgz$/),
  wheel: artifact(/\.whl$/), sdist: artifact(/^reeprov_client-.*\.tar\.gz$/), sample: artifact(/sample\.tgz$/),
};
process.env.REEPROV_INSTALLED = server;
const studio = new StudioServer({ accessKey, store: join(work, "store"), databaseUrl, verbose: Boolean(process.env.DIST_VERBOSE) });

async function step(name, run) {
  const began = Date.now();
  const detail = await run();
  steps.push({ step: name, result: "pass", seconds: Math.round((Date.now() - began) / 100) / 10, ...(detail ? { detail } : {}) });
  console.log(`ok   ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
}

const sh = (file, args, { cwd = work, env = {} } = {}) => new Promise((resolve) => {
  execFile(file, args, { cwd, env: cleanEnv(env), maxBuffer: 1e8 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});
async function must(file, args, options) {
  const result = await sh(file, args, options);
  assert.equal(result.code, 0, `${file} ${args.join(" ")}\n${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
/** The installed command, run from an agent's own directory. */
const reeprov = (args, env) => must(join(server, "node_modules/.bin/reeprov"), args, { cwd: join(work, "agent-ts"), env });
const owner = () => ({ REEPROV_URL: studio.url, REEPROV_ACCESS_KEY: accessKey });

/** Passes everything on, and loses the answer to the first request for each path. */
async function lossyProxy(target) {
  const lost = new Set();
  const proxy = createServer((req, res) => {
    const forward = httpRequest(`${target}${req.url}`, { method: req.method, headers: req.headers }, (answer) => {
      if (!lost.has(req.url)) {
        lost.add(req.url);
        answer.resume().on("end", () => req.socket.destroy());
        return;
      }
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    req.pipe(forward);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${proxy.address().port}`, lost, close: () => proxy.close() };
}

const TYPESCRIPT_AGENT = `
import { ReeprovClient } from "@reeprov/client";
const client = new ReeprovClient({ workflowId: "installed", failOpen: false });
const { run_id } = await client.startRun({ summary: "from the package" });
await client.modelCallCompleted({ run_id, model: "scripted", provider: "none", prompt: "p", response: { a: 1 }, input_tokens: 1, output_tokens: 1 });
await client.toolCallCompleted({ run_id, tool_name: "lookup", arguments: { id: 1 }, output: { found: true }, permission_class: "read_only" });
for (const name of ["one", "two"]) await client.captureBoundary(run_id, { boundaryType: "tool_call", name, input: { name }, output: { ok: true } });
await client.completeRun({ run_id, summary: "done", output: { ok: true } });
console.log(run_id);
`;
const PYTHON_AGENT = `
from reeprov_client import ReeprovClient
client = ReeprovClient(workflow_id="installed", fail_open=False)
run_id = client.start_run(summary="from the package")
client.model_call_completed(run_id=run_id, model="scripted", provider="none", prompt="p", response={"a": 1}, input_tokens=1, output_tokens=1)
client.tool_call_completed(run_id=run_id, tool_name="lookup", arguments={"id": 1}, output={"found": True}, permission_class="read_only")
for name in ("one", "two"):
    client.capture_boundary(run_id, {"boundaryType": "tool_call", "name": name, "input": {"name": name}, "output": {"ok": True}})
client.complete_run(run_id=run_id, summary="done", output={"ok": True})
print(run_id)
`;

/** What the server kept of a run by either agent above. Lost answers must not leave copies. */
async function checkRun(runId) {
  const run = await studio.ok("GET", `/api/runs/${runId}/canonical`);
  assert.equal(run.execution.status.toLowerCase(), "completed");
  const names = run.boundaries.filter((b) => ["one", "two"].includes(b.name)).map((b) => b.name);
  assert.deepEqual(names, ["one", "two"]);
  const { traceEvents } = await studio.ok("GET", `/api/runs/${runId}`);
  const kinds = traceEvents.map((e) => e.event_type).sort();
  assert.deepEqual(kinds, ["model_call_completed", "run_completed", "run_started", "tool_call_completed"]);
}

async function main() {
  await step("the files are the ones in the manifest, and hold nothing private", async () => {
    for (const { file, sha256 } of manifest.artifacts) {
      assert.equal(createHash("sha256").update(await readFile(join(dist, file))).digest("hex"), sha256, file);
    }
    const listed = (await Promise.all([files.server, files.typescript, files.sdist, files.sample].map((f) => must("tar", ["-tzf", f])))).join("\n").split("\n");
    assert.deepEqual(listed.filter((name) => /(^|\/)(\.env|\.git\/|node_modules\/|__tests__\/|keys\.env|\.reeprov\/)|\.(pem|key)$/.test(name)), []);
    return { commit: manifest.commit.slice(0, 7), uncommitted_changes: manifest.uncommitted_changes, files: listed.length };
  });

  await step("a second build gives the same SDKs and sample, byte for byte", async () => {
    const again = join(work, "again");
    await must(process.execPath, [join(root, "scripts/build-distribution.mjs"), "--out", again]);
    const second = JSON.parse(await readFile(join(again, "manifest.json"), "utf8")).artifacts;
    const same = (list) => list.filter((a) => !/^reeprov-\d/.test(a.file)).map((a) => [a.file, a.sha256]);
    assert.deepEqual(same(second), same(manifest.artifacts));
  });

  await step("everything installs into empty directories", async () => {
    for (const name of ["server", "agent-ts", "agent-py"]) await mkdir(join(work, name));
    const npm = (cwd, file) => must("npm", ["install", "--silent", "--no-audit", "--no-fund", file], { cwd });
    const python = async (name, file) => {
      await must("python3", ["-m", "venv", name], { cwd: join(work, "agent-py") });
      await must(join(work, "agent-py", name, "bin/pip"), ["install", "--quiet", "--disable-pip-version-check", file]);
    };
    await Promise.all([npm(server, files.server), npm(join(work, "agent-ts"), files.typescript), python("wheel", files.wheel), python("sdist", files.sdist)]);
    const megabytes = Number((await must("du", ["-sm", server])).split("\t")[0]);
    for (const tool of ["typescript", "vitest", "eslint", "tsx"]) {
      assert.notEqual((await sh("test", ["-e", join(server, "node_modules", tool)])).code, 0, `${tool} is installed`);
    }
    return { server_megabytes: megabytes };
  });

  await step("the command names its version and explains itself", async () => {
    assert.match(await reeprov(["version"]), new RegExp(manifest.version.replaceAll(".", "\\.")));
    assert.match(await reeprov(["--help"]), /reeprov/);
  });

  await step("the installed server starts from another directory and serves Studio", async () => {
    await studio.start();
    const page = await globalThis.fetch(`${studio.url}/dashboard`);
    const html = await page.text();
    assert.equal(page.status, 200);
    const script = /src="(\/_next\/static\/[^"]+\.js)"/.exec(html)?.[1];
    assert.equal((await globalThis.fetch(`${studio.url}${script}`)).status, 200, script);
    assert.equal((await studio.api("GET", "/api/runs", undefined, null)).status, 401);
    const { api } = await studio.ok("GET", "/api/contracts");
    assert.equal(api.server_version, manifest.version);
  });

  const project = `installed-${stamp}`;
  const runs = [];
  await step("both SDKs record once, although the first answer to every kind of request is lost", async () => {
    const { rawIngestKey } = await studio.ok("POST", "/api/projects", { id: project, name: project });
    await writeFile(join(work, "agent-ts/agent.mjs"), TYPESCRIPT_AGENT);
    await writeFile(join(work, "agent-py/agent.py"), PYTHON_AGENT);
    const agents = [
      [process.execPath, "agent.mjs", "agent-ts"],
      [join(work, "agent-py/wheel/bin/python"), "agent.py", "agent-py"],
      [join(work, "agent-py/sdist/bin/python"), "agent.py", "agent-py"],
    ];
    for (const [program, script, directory] of agents) {
      const proxy = await lossyProxy(studio.url);
      try {
        runs.push(await must(program, [script], { cwd: join(work, directory), env: { REEPROV_URL: proxy.url, REEPROV_INGEST_KEY: rawIngestKey, REEPROV_PROJECT_ID: project, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } }));
        assert.ok(proxy.lost.size >= 4, [...proxy.lost].join());
      } finally {
        proxy.close();
      }
      await checkRun(runs.at(-1));
    }
    return { runs: runs.length };
  });

  await step("the installed command issues a key, which reads its own project and nothing else", async () => {
    const issued = JSON.parse(await reeprov(["credentials", "issue", "--project", project, "--role", "read", "--label", "app"], owner()));
    const { status, body } = await studio.api("GET", `/api/runs/${runs[0]}/reliability`, undefined, issued.key);
    assert.deepEqual([status, body.evidence.state], [200, "FINISHED"]);
    assert.equal((await studio.api("GET", "/api/projects", undefined, issued.key)).status, 403);
  });

  await step("an agent of the minimal example replays through the installed command, signed", async () => {
    const agent = join(work, "agent-ts/host");
    await cp(join(server, "node_modules/reeprov/examples/external-agents/minimal-host-adapter"), agent, { recursive: true });
    const { rawIngestKey } = await studio.ok("POST", "/api/projects", { id: `${project}-host`, name: "host" });
    const env = { ...owner(), REEPROV_PROJECT_ID: `${project}-host` };
    const recorded = await must(process.execPath, ["run-live.mjs"], { cwd: agent, env: { ...env, REEPROV_INGEST_KEY: rawIngestKey } });
    const { run_id: runId } = JSON.parse(recorded);
    await reeprov(["runner-key", "create", "--out", "runner.pem"]);
    const { public_key } = JSON.parse(await reeprov(["runner-key", "show", "--key", "runner.pem"]));
    await writeFile(join(work, "agent-ts/runner.pub"), public_key);
    await reeprov(["runner-key", "register", "--project", env.REEPROV_PROJECT_ID, "--name", "laptop", "--public-key", "runner.pub"], owner());
    const { key } = JSON.parse(await reeprov(["credentials", "issue", "--project", env.REEPROV_PROJECT_ID, "--role", "runner", "--label", "laptop"], owner()));
    const output = await reeprov(["host-replay", "--run", runId, "--adapter", join(agent, "adapter.mjs"), "--server", studio.url, "--upload", "--sign-key", "runner.pem"], { REEPROV_RUNNER_CREDENTIAL: key });
    assert.match(output, /VERIFIED/);
  });

  await step("the project is exported, deleted and brought back by the installed command", async () => {
    const before = await studio.ok("GET", `/api/runs/${runs[0]}/canonical`);
    await reeprov(["project", "export", "--project", project, "--out", "project.json"], owner());
    await studio.ok("DELETE", `/api/projects/${project}?confirmation=${project}`);
    await reeprov(["project", "import", "--from", "project.json"], owner());
    assert.deepEqual(await studio.ok("GET", `/api/runs/${runs[0]}/canonical`), before);
    const report = JSON.parse(await reeprov(["storage", "verify"], { REEPROV_STORE_DIR: join(work, "store"), REEPROV_HOME: join(work, "store"), ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}) }));
    assert.deepEqual(report.problems, []);
  });

  await step("the server has its data after a restart", async () => {
    await studio.kill();
    await studio.start();
    for (const id of runs) await checkRun(id);
  });
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await studio.kill();
  if (process.env.DIST_KEEP && !failure) await writeFile(process.env.DIST_KEEP, server);
  else await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const report = { result: failure ? "fail" : "pass", store: databaseUrl ? "postgres" : "file", finished_at: new Date().toISOString(), node: process.version, version: manifest.version, commit: manifest.commit, steps, ...(failure ? { error: String(failure.message ?? failure).slice(0, 2000) } : {}) };
if (process.env.DIST_EVIDENCE) await writeFile(process.env.DIST_EVIDENCE, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Distribution qualification: ${report.result} (${steps.length} steps, ${report.store} store)`);
if (failure) process.exitCode = 1;
