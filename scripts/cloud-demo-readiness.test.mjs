import { test } from "vitest";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { probeBackend, waitForBackend } from "./cloud-demo-readiness.mjs";

test("waits for the backend before advertising readiness", async () => {
  let attempts = 0;
  await waitForBackend({ port: 3001, timeoutMs: 2000, retryMs: 1, probe: async () => ++attempts >= 3 });
  assert.equal(attempts, 3);
});

test("fails closed when the backend never becomes ready", async () => {
  await assert.rejects(waitForBackend({ port: 3001, timeoutMs: 15, retryMs: 1, probe: async () => false }), /did not become ready/);
});

test("checks HTTP health rather than just accepting an open port", async () => {
  let healthy = false;
  const server = createServer((req, res) => {
    res.writeHead(healthy && req.url === "/api/health" ? 200 : 503);
    res.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    assert.equal(await probeBackend(port), false);
    healthy = true;
    assert.equal(await probeBackend(port), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
