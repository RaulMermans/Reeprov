import { URL } from "node:url";

const pages = new Set([
  "/dashboard", "/dashboard/projects", "/dashboard/agents", "/dashboard/runs", "/dashboard/runs/compare",
  "/dashboard/evals", "/dashboard/regressions", "/dashboard/connect", "/dashboard/replay",
  "/dashboard/investigations",
]);
const reads = new Set([
  "/api/health", "/api/auth/session", "/api/projects", "/api/projects/demo-support-agent",
  "/api/projects/demo-support-agent/readiness", "/api/runs", "/api/runs/compare",
  "/api/dashboard/pulse", "/api/evals/definitions", "/api/evals/suites",
  "/api/evals/datasets", "/api/evals/runs", "/api/baselines", "/api/regressions/reports",
  "/api/capabilities/snapshots", "/api/policy-drift", "/api/releases",
  "/api/investigations",
]);
const runs = new Set(["demo_run_success_001", "demo_run_failure_002"]);
const investigations = new Set(["demo_investigation_incident_triage"]);
const queryKeys = new Set(["_rsc", "limit", "projectId", "workflowId", "status", "id", "version",
  "baseline", "candidate", "comparisonId", "project_id", "agent_id", "baseline_id", "runId", "q", "method",
  "wizard", "demo", "step", "tab"]);
const safeId = /^[a-zA-Z0-9_-]{1,160}$/;

/** Default-deny exact route boundary. No credentials or arbitrary proxy targets. */
export function classifyDemoRequest(method, target) {
  if (method !== "GET" && method !== "HEAD") return { status: 405 };
  if (typeof target !== "string" || target.length > 2048 || !target.startsWith("/") || target.startsWith("//")) return { status: 400 };
  const path = target.split("?")[0];
  if (!/^\/[a-zA-Z0-9_./-]*$/.test(path) || path.includes("//") || path.split("/").some(part => part === "." || part === "..")) return { status: 400 };
  const parsed = new URL(target, "http://127.0.0.1");
  if (parsed.hash || parsed.pathname !== path) return { status: 400 };
  // Shared links may carry tracking parameters. Strip them before forwarding;
  // never relax validation of operational query parameters or routes.
  const trackingKeys = [...parsed.searchParams.keys()].filter(key => /^(utm_[a-z0-9_]+|gclid|fbclid|msclkid)$/i.test(key));
  for (const key of trackingKeys) parsed.searchParams.delete(key);
  for (const [key, value] of parsed.searchParams) {
    if (!queryKeys.has(key) || !safeId.test(value)) return { status: 400 };
  }
  const sanitizedTarget = path + parsed.search;
  if (path === "/") return { status: 302, location: "/dashboard/projects" };
  if (path === "/api/auth/session") return { status: 200, session: true };
  if (pages.has(path) || reads.has(path) || path === "/favicon.ico" ||
      /^\/_next\/static\/[a-zA-Z0-9_./-]+$/.test(path)) return { status: 200, target: sanitizedTarget };
  const runPage = /^\/dashboard\/runs\/([a-zA-Z0-9_-]+)$/.exec(path);
  const runRead = /^\/api\/runs\/([a-zA-Z0-9_-]+)(?:\/canonical)?$/.exec(path);
  const compareRead = /^\/api\/runs\/compare\/([a-zA-Z0-9_-]{1,160})$/.exec(path);
  const invPage = /^\/dashboard\/investigations\/([a-zA-Z0-9_-]+)$/.exec(path);
  const invRead = /^\/api\/investigations\/([a-zA-Z0-9_-]+)$/.exec(path);
  const invExpRead = /^\/api\/investigations\/([a-zA-Z0-9_-]+)\/experiments(?:\/[a-zA-Z0-9_-]+)?$/.exec(path);
  if ((runPage && runs.has(runPage[1])) || (runRead && runs.has(runRead[1])) || compareRead) return { status: 200, target: sanitizedTarget };
  if ((invPage && investigations.has(invPage[1])) || (invRead && investigations.has(invRead[1]))) return { status: 200, target: sanitizedTarget };
  if (invExpRead && investigations.has(invExpRead[1])) return { status: 200, target: sanitizedTarget };
  return { status: 404 };
}
