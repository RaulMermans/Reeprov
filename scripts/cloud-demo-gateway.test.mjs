import { test } from "vitest";
import assert from "node:assert/strict";
import { classifyDemoRequest as classify } from "./cloud-demo-gateway.mjs";

test("allows only inspected fixture reads and Studio routes", () => {
  for (const url of ["/dashboard/projects", "/dashboard/agents", "/dashboard/connect", "/dashboard/connect?method=typescript", "/dashboard/replay", "/dashboard/investigations", "/dashboard/investigations/demo_investigation_incident_triage", "/dashboard/runs", "/dashboard/runs/compare", "/api/projects", "/api/runs?limit=100", "/api/runs/demo_run_success_001/canonical", "/api/runs/compare/example", "/api/evals/suites", "/api/regressions/reports", "/api/investigations", "/api/investigations/demo_investigation_incident_triage", "/_next/static/chunks/123.js"]) assert.equal(classify("GET", url).status, 200, url);
  assert.equal(classify("GET", "/").location, "/dashboard/projects");
  assert.equal(classify("GET", "/api/auth/session").session, true);
});

test("rejects mutations, admin, scanner, arbitrary runs and traversal", () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) assert.equal(classify(method, "/api/runs/compare").status, 405);
  for (const method of ["POST", "DELETE"]) assert.equal(classify(method, "/api/projects/demo-support-agent/ingest-key").status, 405);
  assert.equal(classify("POST", "/api/projects").status, 405);
  assert.equal(classify("POST", "/api/runs/start").status, 405);
  assert.equal(classify("POST", "/v1/traces").status, 405);
  assert.equal(classify("POST", "/api/v1/traces").status, 405);
  assert.equal(classify("POST", "/api/ingest/import").status, 405);
  assert.equal(classify("POST", "/api/investigations").status, 405);
  assert.equal(classify("PATCH", "/api/investigations/demo_investigation_incident_triage").status, 405);
  assert.equal(classify("POST", "/api/investigations/demo_investigation_incident_triage/experiments").status, 405);
  assert.equal(classify("GET", "/api/investigations/private_case").status, 404);
  assert.equal(classify("GET", "/v1/traces").status, 404);
  assert.equal(classify("GET", "/api/ingest/import").status, 404);
  for (const url of ["/api/admin/migrate", "/api/scan", "/api/repos", "/api/projects/demo-support-agent/export", "/api/runs/other-run", "/dashboard/settings", "/api/auth/unlock"]) assert.equal(classify("GET", url).status, 404, url);
  for (const url of ["//example.com", "/api/runs/../admin/migrate", "/api/runs/%2e%2e/admin", "/api/baselines?id=../secret", "/api/runs?url=http://example.com", "/_next/static/../../api/admin/migrate"]) assert.equal(classify("GET", url).status, 400, url);
});

 test("strips tracking parameters from shared links without weakening route policy", () => {
  assert.deepEqual(classify("GET", "/dashboard?utm_source=chatgpt.com"), { status: 200, target: "/dashboard" });
  assert.deepEqual(classify("GET", "/dashboard/runs/compare?utm_source=LinkedIn&baseline=demo_run_success_001&fbclid=abc.def"), { status: 200, target: "/dashboard/runs/compare?baseline=demo_run_success_001" });
  assert.equal(classify("GET", "/api/admin/migrate?utm_source=chatgpt.com").status, 404);
  assert.equal(classify("POST", "/dashboard?utm_source=chatgpt.com").status, 405);
  assert.equal(classify("GET", "/api/runs?utm_source=chatgpt.com&url=http://example.com").status, 400);
});
