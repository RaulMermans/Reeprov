import { spawn, spawnSync } from "node:child_process";
import { createServer, request } from "node:http";
import { mkdtempSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { setTimeout } from "node:timers";
import { waitForBackend } from "./cloud-demo-readiness.mjs";
import { classifyDemoRequest } from "./cloud-demo-gateway.mjs";

if (process.env.REEPROV_HOSTED_DEMO !== "1") throw new Error("Explicit hosted demo mode is required.");
const port = Number(process.env.PORT ?? "8080");
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 3001) throw new Error("Invalid demo port");
const root = mkdtempSync("/tmp/reeprov-demo-");
// Explicit allowlist: never pass Cloud Run, database, provider or access secrets to the backend.
const env = {
  PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  HOME: root,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  REEPROV_HOSTED_DEMO: "1",
  REEPROV_MODE: "personal_local",
  REEPROV_HOME: root,
  REEPROV_STORE_DIR: root,
  PORT: "3001",
  HOSTNAME: "127.0.0.1",
};
const seeded = spawnSync(process.execPath, ["scripts/cloud-demo-seed.mjs"], { env, stdio: "inherit", timeout: 60000 });
if (seeded.status !== 0) throw new Error("Unable to initialize synthetic demo");
const child = spawn(process.execPath, [".next/standalone/server.js"], { env, stdio: "inherit" });
let closing = false;
child.once("exit", () => { if (!closing) process.exit(1); });
child.once("error", () => process.exit(1));

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
const server = createServer((req, res) => {
  const decision = classifyDemoRequest(req.method, req.url);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  if (decision.location) { res.writeHead(302, { location: decision.location }); res.end(); return; }
  if (decision.status !== 200) {
    req.resume();
    json(res, decision.status, { error: "Public synthetic demo is read-only. This route is not available." });
    return;
  }
  if (decision.session) {
    json(res, 200, { mode: "hosted_demo", requiresAuth: false, authenticated: true, operatorType: "public_read_only" });
    return;
  }
  // Forward only presentation headers; discard cookies, authorization and all routing override headers.
  const headers = { host: "127.0.0.1:3001" };
  for (const key of ["accept", "rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch"]) {
    if (typeof req.headers[key] === "string" && req.headers[key].length <= 8192) headers[key] = req.headers[key];
  }
  const upstream = request({ hostname: "127.0.0.1", port: 3001, path: decision.target, method: req.method, headers, timeout: 15000 }, incoming => {
    const forwarded = {};
    for (const key of ["content-type", "content-encoding", "vary", "cache-control", "etag", "content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy", "x-robots-tag"]) {
      if (incoming.headers[key] !== undefined) forwarded[key] = incoming.headers[key];
    }
    if (incoming.headers.location && /^\/(?!\/)/.test(incoming.headers.location)) forwarded.location = incoming.headers.location;
    res.writeHead(incoming.statusCode ?? 502, forwarded);
    incoming.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", error => {
    if (res.destroyed) return;
    console.error("Demo upstream request failed:", error.code ?? error.name);
    if (!res.headersSent) json(res, 503, { error: "Demo backend unavailable" }); else res.destroy();
  });
  res.on("close", () => upstream.destroy());
  req.resume();
  upstream.end();
});
server.requestTimeout = 20000;
server.headersTimeout = 10000;
// Cloud Run considers the container ready when the external port opens.
// Keep that port closed until the internal Next.js HTTP backend is healthy.
try {
  await waitForBackend({ port: 3001 });
} catch (error) {
  console.error("Demo backend failed startup readiness:", error.message);
  child.kill("SIGTERM");
  process.exit(1);
}
server.listen(port, "0.0.0.0", () => console.info("Reeprov read-only demo gateway listening on " + port));
const stop = () => {
  if (closing) return;
  closing = true;
  child.kill("SIGTERM");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
