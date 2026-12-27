#!/usr/bin/env node
/**
 * The container image on a volume that an earlier image wrote: upgrade, crash,
 * backup and restore, with plain Docker commands. Needs a Docker daemon.
 *
 *   CONTAINER_FROM=<earlier image> CONTAINER_IMAGE=<this image> node scripts/qualify-container.mjs
 *
 * CONTAINER_EVIDENCE writes the results to that file.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { freePort } from "./lib/studio-server.mjs";

const { CONTAINER_FROM: from, CONTAINER_IMAGE: image, CONTAINER_EVIDENCE: evidence } = process.env;
if (!from || !image) throw new Error("CONTAINER_FROM and CONTAINER_IMAGE name the two images.");
const exec = promisify(execFile);
const docker = async (...args) => (await exec("docker", args, { maxBuffer: 1e8 })).stdout.trim();
const stamp = `${Date.now().toString(36)}${process.pid}`;
const key = `container-owner-key-${stamp}`;
const project = `container-${stamp}`;
const volumes = [`reeprov-${stamp}`, `reeprov-${stamp}-restored`];
const STORE = "/home/nextjs/.reeprov";
const work = await mkdtemp(join(tmpdir(), "reeprov-container-"));
const started = [];
const steps = [];
const step = async (name, run) => {
  const detail = await run();
  steps.push({ step: name, result: "pass", ...(detail ? { detail } : {}) });
  console.log(`ok   ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
};

async function start(name, volume) {
  const port = await freePort();
  const container = `reeprov-${stamp}-${started.length}`;
  started.push(container);
  await docker("run", "-d", "--name", container, "-e", `REEPROV_ACCESS_KEY=${key}`, "-e", `REEPROV_INGEST_KEY=unused-${stamp}`, "-p", `127.0.0.1:${port}:3000`, "-v", `${volume}:${STORE}`, name);
  return ready({ container, url: `http://127.0.0.1:${port}` });
}
async function ready(server) {
  for (let i = 0; i < 120; i++) {
    if (await globalThis.fetch(`${server.url}/api/health`).then((r) => r.ok, () => false)) return server;
    await sleep(500);
  }
  throw new Error(`The server did not start:\n${await docker("logs", server.container)}`);
}
async function call({ url }, method, path, body, as = key) {
  const response = await globalThis.fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", ...(as ? { "x-reeprov-key": as } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
async function ok(...args) {
  const { status, body } = await call(...args);
  assert.ok(status < 300, `${args[1]} ${args[2]}: ${status} ${JSON.stringify(body).slice(0, 500)}`);
  return body;
}
// camelCase: 0.1.0-beta.1 knows no other form.
async function record(server, ingestKey, run_id) {
  await ok(server, "POST", "/api/runs/start", { run_id, project_id: project, project_name: project, workflow_id: "w", summary: "s" }, ingestKey);
  await ok(server, "POST", "/api/traces/boundaries", { boundaries: [{ runId: run_id, boundaryId: "one", boundaryType: "tool_call", name: "lookup", input: { id: 1 }, output: { text: "x".repeat(20_000) } }] }, ingestKey);
  await ok(server, "POST", "/api/runs/complete", { run_id, summary: "done", output: { ok: true } }, ingestKey);
}
const facts = async (server, id) => {
  const { boundaries, execution } = await ok(server, "GET", `/api/runs/${id}/canonical`);
  return { status: execution.status, calls: boundaries.map((b) => [b.boundary_id, b.name, b.input, b.output]) };
};

async function main() {
  let ingestKey, recorded, server;
  const first = `${project}-first`;
  const second = `${project}-second`;
  await step("the earlier image records into a new volume", async () => {
    server = await start(from, volumes[0]);
    ingestKey = (await ok(server, "POST", "/api/projects", { id: project, name: project })).rawIngestKey;
    await record(server, ingestKey, first);
    recorded = await facts(server, first);
    assert.equal(recorded.calls.length, 1);
    await docker("stop", server.container);
  });
  await step("this image reads that volume, and the old key goes on recording", async () => {
    server = await start(image, volumes[0]);
    assert.deepEqual(await facts(server, first), recorded);
    await record(server, ingestKey, second);
  });
  await step("it does not run as root, asks for the key, reports its health, and logs no key", async () => {
    assert.notEqual(await docker("exec", server.container, "id", "-u"), "0");
    assert.equal((await call(server, "GET", "/api/runs", undefined, null)).status, 401);
    for (let i = 0; i < 80 && await docker("inspect", "-f", "{{.State.Health.Status}}", server.container) !== "healthy"; i++) await sleep(500);
    assert.equal(await docker("inspect", "-f", "{{.State.Health.Status}}", server.container), "healthy");
    const { stdout, stderr } = await exec("docker", ["logs", server.container]);
    assert.ok(![key, ingestKey].some((secret) => (stdout + stderr).includes(secret)));
  });
  await step("after kill -9 it has everything, and the store is intact", async () => {
    await docker("kill", server.container);
    server = await start(image, volumes[0]);
    assert.deepEqual(await facts(server, first), recorded);
    assert.equal((await facts(server, second)).status.toLowerCase(), "completed");
    const report = JSON.parse(await docker("exec", server.container, "node", "bin/reeprov.mjs", "storage", "verify"));
    assert.deepEqual(report.problems, []);
    await docker("stop", server.container);
  });
  await step("a copy of the volume, restored into a new one, serves the same evidence", async () => {
    await docker("run", "--rm", "-u", "0", "--entrypoint", "tar", "-v", `${volumes[0]}:/data:ro`, "-v", `${work}:/backup`, image, "-czf", "/backup/reeprov.tgz", "-C", "/data", ".");
    await docker("run", "--rm", "-u", "0", "--entrypoint", "tar", "-v", `${volumes[1]}:/data`, "-v", `${work}:/backup:ro`, image, "-xzf", "/backup/reeprov.tgz", "-C", "/data");
    server = await start(image, volumes[1]);
    assert.deepEqual(await facts(server, first), recorded);
    await record(server, ingestKey, `${project}-third`);
  });
  await step("image sizes", async () => Object.fromEntries(await Promise.all([["earlier_mb", from], ["this_mb", image]].map(async ([label, name]) => [label, Math.round(Number(await docker("image", "inspect", "-f", "{{.Size}}", name)) / 1e6)]))));
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  for (const container of started) await docker("rm", "-f", container).catch(() => undefined);
  for (const volume of volumes) await docker("volume", "rm", "-f", volume).catch(() => undefined);
  await rm(work, { recursive: true, force: true }).catch(() => undefined); // the archive belongs to root
}
if (evidence) await writeFile(evidence, `${JSON.stringify({ result: failure ? "fail" : "pass", finished_at: new Date().toISOString(), steps, ...(failure ? { error: String(failure.message).slice(0, 2000) } : {}) }, null, 2)}\n`);
console.log(`Container qualification: ${failure ? "fail" : "pass"} (${steps.length} steps)`);
if (failure) process.exitCode = 1;
