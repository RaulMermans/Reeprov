/** The internal adversarial campaign of Sprint 35: docs/security/security-dossier.md. Each test failed before its fix, unless it says otherwise. */
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as importArtifact } from "@/app/api/ingest/import/route";
import { POST as createProject } from "@/app/api/projects/route";
import { POST as completeRun } from "@/app/api/runs/complete/route";
import { POST as failRun } from "@/app/api/runs/fail/route";
import { POST as startRun } from "@/app/api/runs/start/route";
import { POST as postBoundaries } from "@/app/api/traces/boundaries/route";
import { POST as postEvents } from "@/app/api/traces/events/route";
import { POST as unlock } from "@/app/api/auth/unlock/route";
import { POST as otlp } from "@/app/api/v1/traces/route";
import { POST as scanZip } from "@/app/api/scan-zip/route";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { sanitizeString } from "@/lib/core/capture/redaction";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { webLink } from "@/lib/dashboard/webLink";
import { redactSecrets } from "@/lib/scanner/redactSecrets";
import { validateLauncherConfig } from "@/scripts/start-reeprov";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { answer, backends, newProject, OWNER, recordRun, request, startBackend, stopBackend, unavailable } from "../s29/helpers";

const milliseconds = (work: () => unknown) => { const start = performance.now(); work(); return performance.now() - start; };

describe("text that is made to be slow to check for secrets", () => {
  const HOSTILE = ["-----BEGIN PRIVATE KEY-----", "http://a:", "http://", "postgres://", "Bearer ", "sk-", "?token=", "a:b@", "SECRET = "];
  it.each(HOSTILE)("%s, repeated to 400 KB, is checked in linear time", (seed) => {
    const text = seed.repeat(Math.ceil(400_000 / seed.length));
    expect(milliseconds(() => sanitizeString(text))).toBeLessThan(1_500);
    expect(milliseconds(() => redactSecrets(text.slice(0, 100_000)))).toBeLessThan(1_500);
  });

  it("still removes the secrets that those patterns are for", () => {
    const key = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
    for (const text of [`x ${key} y`, `-----BEGIN PRIVATE KEY----- cut off ${key}`]) expect(sanitizeString(text).sanitized).not.toContain("abc");
    for (const url of ["postgres://user:hunter2@db/x", "redis://:hunter2@cache", "rediss://u:hunter2@cache"]) {
      expect(sanitizeString(url).sanitized, url).not.toContain("hunter2");
    }
  });
});

describe("links in recorded data", () => {
  it("lets only web addresses become links", () => {
    expect(webLink("https://example.com/a")).toBe("https://example.com/a");
    for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,x", "/relative", "", undefined]) expect(webLink(bad)).toBeUndefined();
  });
});

describe("the launcher", () => {
  const start = (key: string) => validateLauncherConfig({ mode: "self_hosted", host: "0.0.0.0", port: 3000, isDev: false, extraArgs: [] }, { NODE_ENV: "test", REEPROV_ACCESS_KEY: key });
  it("warns about an access key that could be guessed, without printing it", () => {
    const { valid, logs } = start("hunter2");
    expect(valid).toBe(true);
    expect(logs.join()).toMatch(/could be guessed/);
    expect(logs.join()).not.toContain("hunter2");
    expect(start("x".repeat(32)).logs.join()).not.toMatch(/WARNING/);
  });
});

describe("every page", () => {
  it("is sent with a policy that loads and frames nothing from elsewhere", async () => {
    const config = (await import(createRequire(import.meta.url).resolve("../../next.config.mjs"))).default as { headers(): Promise<Array<{ headers: Array<{ key: string; value: string }> }>> };
    const policy = (await config.headers())[0]!.headers.find((h) => h.key === "Content-Security-Policy")!.value;
    for (const part of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"]) expect(policy).toContain(part);
    expect(policy).not.toMatch(/https?:|\*|unsafe-eval/);
  });
});

describe("changes that a browser sends for another page", () => {
  afterEach(() => vi.unstubAllEnvs());
  const attempt = (mode: string, headers: Record<string, string>, method = "POST") => {
    vi.stubEnv("REEPROV_MODE", mode);
    vi.stubEnv("REEPROV_ACCESS_KEY", mode === "self_hosted" ? OWNER : "");
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken()}`;
    return authorizeRequest(new Request("http://127.0.0.1:3000/api/projects", { method, headers: { host: "127.0.0.1:3000", ...(mode === "self_hosted" ? { cookie } : {}), ...headers } }), { capability: "DASHBOARD_WRITE" })
      .then(() => "allowed", (error: { code: string }) => error.code);
  };
  it.each(["self_hosted", "personal_local"])("are refused in %s, also from another port of the same host", async (mode) => {
    expect(await attempt(mode, { "sec-fetch-site": "same-site", origin: "http://127.0.0.1:8080" })).toBe("cross_origin_request");
    expect(await attempt(mode, { origin: "http://127.0.0.1:8080" })).toBe("cross_origin_request");
    expect(await attempt(mode, { "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:3000" })).toBe("allowed");
    expect(await attempt(mode, { origin: "http://127.0.0.1:3000" })).toBe("allowed");
    expect(await attempt(mode, {})).toBe("allowed");
  });
  it("do not stop reading, and a proxy that names the public host is understood", async () => {
    expect(await attempt("self_hosted", { "sec-fetch-site": "same-site" }, "GET")).toBe("allowed");
    expect(await attempt("self_hosted", { origin: "https://studio.example", "x-forwarded-host": "studio.example" })).toBe("allowed");
  });
});

/** A body without a declared length, of which only what the server asks for is made. */
function endless(path: string, key: string | undefined, type = "application/json", extra: Record<string, string> = {}) {
  let sent = 0;
  const chunk = new Uint8Array(256 * 1024).fill(32);
  const body = new ReadableStream<Uint8Array>({ pull(c) { sent += chunk.byteLength; if (sent > 200 * 1024 * 1024) c.close(); else c.enqueue(chunk); } });
  const init = { method: "POST", body, duplex: "half", headers: { "content-type": type, host: "127.0.0.1:3000", ...(key ? { "x-reeprov-key": key } : {}), ...extra } };
  return { request: new Request(`http://127.0.0.1:3000${path}`, init as RequestInit), sent: () => sent };
}

describe.each(backends)("hostile requests on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  beforeAll(async () => { if (!unavailable(postgres)) server = await startBackend(postgres); });
  afterAll(async () => { if (!unavailable(postgres)) await stopBackend(server, postgres); });

  only("a body without an end is read up to the limit, and not at all without a key", async () => {
    const { ingestKey } = await newProject();
    const MB = 1024 * 1024;
    for (const [name, handler, key, limit, type] of [
      ["events", postEvents, ingestKey, 32, undefined],
      ["import", importArtifact, ingestKey, 2, undefined],
      ["otlp", otlp, ingestKey, 4, undefined],
      ["zip", scanZip, OWNER, 5, "multipart/form-data; boundary=x"],
      ["unlock", unlock, undefined, 0.01, undefined],
    ] as const) {
      const body = endless(`/api/${name}`, key, type);
      const status = (await handler(body.request as never)).status;
      expect([400, 413], name).toContain(status);
      expect(body.sent(), name).toBeLessThan(limit * MB + 2 * MB);
      if (key) {
        const anonymous = endless(`/api/${name}`, undefined, type);
        expect((await handler(anonymous.request as never)).status, name).toBe(401);
        expect(anonymous.sent(), name).toBeLessThan(MB);
      }
    }
  });

  only("values nested without end, and a property that names a prototype, are a 400", async () => {
    const { id, ingestKey } = await newProject();
    const start = (extra: string) => startRun(new Request("http://127.0.0.1:3000/api/runs/start", {
      method: "POST", headers: { "x-reeprov-key": ingestKey, "content-type": "application/json" }, body: `{"project_id":"${id}","project_name":"p","workflow_id":"w","summary":"s"${extra}}`,
    }));
    expect((await start(`,"metadata":${"[".repeat(50_000)}${"]".repeat(50_000)}`)).status).toBe(400);
    expect((await start(',"metadata":{"a":{"__proto__":{"admin":true}}}')).status).toBe(400);
    expect((await start("")).status).toBeLessThan(300);
  });

  only("text that PostgreSQL cannot store is kept in both stores with a mark, instead of being lost", async () => {
    const { id, ingestKey } = await newProject();
    const run_id = `run_${id}`;
    const at = new Date().toISOString();
    const output = { "k\u0000": "binary \u0000 output, half a pair \uD800., a whole one \u{1F600}" };
    await startRun(request("/api/runs/start", ingestKey, { run_id, project_id: id, project_name: "p", workflow_id: "w", summary: "s" }));
    const boundary = await answer(await postBoundaries(request("/api/traces/boundaries", ingestKey, { run_id, project_id: id, boundaries: [{ boundary_id: "b", run_id, sequence_index: 0, boundary_type: "tool_call", name: "x", input: {}, output }] }) as never));
    expect(boundary.status, JSON.stringify(boundary.body)).toBe(200);
    const event = { event_id: "e", run_id, workflow_id: "w", project_id: id, event_type: "tool_call_completed", status: "completed", timestamp: at, output_summary: "a\u0000b" };
    expect((await postEvents(request("/api/traces/events", ingestKey, { events: [event] }) as never)).status).toBeLessThan(300);
    expect((await completeRun(request("/api/runs/complete", ingestKey, { run_id, summary: "done\u0000" }))).status).toBe(200);
    const stored = JSON.stringify(await getCanonicalRun(run_id));
    expect(stored).toContain("binary \uFFFD output, half a pair \uFFFD., a whole one \u{1F600}");
    expect(stored).toContain("REPLACED_UNSTORABLE_CHARACTER");
    expect((await createProject(request("/api/projects", OWNER, { name: "a\u0000b" }))).status).toBeLessThan(500);
  });

  // The two below held before the sprint. They are here because nothing said so in one place.
  only("an ingest key writes nothing into a run of another project", async () => {
    const [mine, other] = [await newProject("mine"), await newProject("other")];
    const run = await recordRun(other);
    const run_id = run.identity.run_id;
    const at = new Date().toISOString();
    const event = { event_id: "evil", run_id, workflow_id: "w", project_id: mine.id, event_type: "run_failed", status: "failed", timestamp: at };
    for (const [name, handler, body] of [
      ["events", postEvents, { events: [event] }],
      ["events", postEvents, { events: [{ ...event, project_id: other.id }] }],
      ["boundaries", postBoundaries, { run_id, boundaries: [{ boundary_id: "evil", sequence_index: 99, boundary_type: "tool_call", name: "x", timestamp: at, input: {}, output: {} }] }],
      ["complete", completeRun, { run_id, summary: "evil" }],
      ["fail", failRun, { run_id, error_summary: "evil" }],
      ["start", startRun, { run_id, project_id: mine.id, project_name: "m", workflow_id: "w", summary: "evil" }],
    ] as const) await handler(request(`/api/${name}`, mine.ingestKey, body) as never);
    expect(await getCanonicalRun(run_id)).toEqual(run);
  });

  only("ids that look like paths stay names", async () => {
    const { id, ingestKey } = await newProject();
    for (const run_id of ["../../../etc/passwd", "..", "a/../../b", "C:\\x", "x\u0000y", "'; DROP TABLE ap_runs; --"]) {
      const { status } = await answer(await startRun(request("/api/runs/start", ingestKey, { run_id, project_id: id, project_name: "p", workflow_id: "w", summary: "s" })));
      expect(status, run_id).toBeLessThan(500);
      if (status < 300) expect((await getCanonicalRun(run_id.replace("\u0000", "\uFFFD")))?.identity.project_id).toBe(id);
    }
    expect((await createProject(request("/api/projects", OWNER, { id: "../../outside", name: "x" }))).status).toBeLessThan(500);
  });
});
