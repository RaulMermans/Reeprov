import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyDemoRequest as classify } from "./cloud-demo-gateway.mjs";

test("allows only inspected fixture reads and Studio routes", () => {
  for (const url of ["/dashboard/projects", "/dashboard/runs", "/dashboard/runs/compare", "/api/projects", "/api/runs?limit=100", "/api/runs/demo_run_success_001/canonical", "/api/runs/compare/example", "/api/evals/suites", "/api/regressions/reports", "/_next/static/chunks/123.js"]) assert.equal(classify("GET", url).status, 200, url);
  assert.equal(classify("GET", "/").location, "/dashboard/projects");
  assert.equal(classify("GET", "/api/auth/session").session, true);
});

test("rejects mutations, admin, scanner, arbitrary runs and traversal", () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) assert.equal(classify(method, "/api/runs/compare").status, 405);
  for (const url of ["/api/admin/migrate", "/api/scan", "/api/repos", "/api/projects/demo-support-agent/export", "/api/runs/other-run", "/dashboard/settings", "/api/auth/unlock"]) assert.equal(classify("GET", url).status, 404, url);
  for (const url of ["//example.com", "/api/runs/../admin/migrate", "/api/runs/%2e%2e/admin", "/api/baselines?id=../secret", "/api/runs?url=http://example.com", "/_next/static/../../api/admin/migrate"]) assert.equal(classify("GET", url).status, 400, url);
});
