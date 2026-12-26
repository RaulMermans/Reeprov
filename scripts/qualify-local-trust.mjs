#!/usr/bin/env node
/**
 * personal_local, started without the launcher on every interface: the setup
 * that once let any machine on the network in with a forged Host header.
 *
 *   npm run build && npm run test:local-trust
 *
 * Requests go to this machine's own network address, so for the server they
 * come from a remote peer.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import console from "node:console";
import process from "node:process";
import { cleanEnv, freePort, root } from "./lib/studio-server.mjs";

const external = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
assert.ok(external, "This check needs a network interface besides loopback.");

const store = await mkdtemp(join(tmpdir(), "reeprov-trust-"));
const port = await freePort();
const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "0.0.0.0", "-p", String(port)], {
  cwd: root, stdio: "ignore", detached: true,
  env: cleanEnv({ REEPROV_STORE_DIR: store, REEPROV_HOME: store }),
});

/** fetch cannot send a forged Host header; http.request can. */
function call(address, { method = "GET", path = "/api/projects", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: address, port, path, method, headers: { "content-type": "application/json", ...headers } }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk)).on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject).end(body && JSON.stringify(body));
  });
}

try {
  for (let i = 0; (await call("127.0.0.1", { path: "/api/health" }).catch(() => ({}))).status !== 200; i++) {
    assert.ok(i < 120, "The server did not start.");
    await sleep(250);
  }
  const local = { host: `127.0.0.1:${port}` };
  const create = { method: "POST", body: { id: "intruder", name: "x" } };
  const refused = [
    ["remote, honest", external, {}],
    ["remote, forged Host", external, { headers: local }],
    ["remote, forged Host localhost", external, { headers: { host: "localhost" } }],
    ["remote, forged Host IPv6", external, { headers: { host: `[::1]:${port}` } }],
    ...["x-forwarded-for", "x-real-ip", "x-forwarded-host", "x-reeprov-socket-peer"].map((name) =>
      [`remote, forged ${name}`, external, { headers: { ...local, [name]: "127.0.0.1" } }]),
    ["remote, forged Forwarded", external, { headers: { ...local, forwarded: "for=127.0.0.1;host=localhost" } }],
    ["remote, forged Host, creates a project", external, { ...create, headers: local }],
    ["local, rebound DNS name", "127.0.0.1", { headers: { host: `attacker.example:${port}` } }],
    ["local proxy for a remote client", "127.0.0.1", { headers: { ...local, "x-forwarded-for": "203.0.113.7" } }],
    ["local browser, another site", "127.0.0.1", { ...create, headers: { ...local, origin: "https://attacker.example" } }],
  ];
  for (const [name, address, options] of refused) {
    const { status } = await call(address, options);
    assert.equal(status, 403, `${name}: ${status}`);
    console.log(`ok refused: ${name}`);
  }
  const honest = await call("127.0.0.1", { headers: local });
  assert.equal(honest.status, 200);
  assert.ok(!honest.text.includes("intruder"), "a refused request created a project");
  console.log("ok allowed: local, honest, without a key");
} finally {
  try { process.kill(-server.pid, "SIGKILL"); } catch { /* already gone */ }
  await rm(store, { recursive: true, force: true, maxRetries: 5 });
}
