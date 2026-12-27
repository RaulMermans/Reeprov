/** What each kind of key may do, over every route that the application has. On files and PostgreSQL. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { GET as listRuns } from "@/app/api/runs/route";
import { GET as eligibility } from "@/app/api/runs/[runId]/replay-eligibility/route";
import { GET as reliability } from "@/app/api/runs/[runId]/reliability/route";
import { GET as detail } from "@/app/api/runs/[runId]/route";
import { GET as credentialsList, POST as credentialsIssue } from "@/app/api/projects/[projectId]/credentials/route";
import { POST as keysRegister } from "@/app/api/projects/[projectId]/runner-keys/route";
import { DELETE as deleteProject } from "@/app/api/projects/[projectId]/route";
import { issueCredential, revokeCredential } from "@/lib/auth/projectCredentials";
import { ROUTE_SECURITY_INVENTORY } from "@/lib/auth/routeInventory";
import { createSessionToken, revokeSession, verifySession } from "@/lib/auth/session";
import { generateRunnerKey } from "@/lib/core/attestation/envelope";
import { getRunStore } from "@/lib/db/getStores";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { answer, backends, context, credential, newProject, OWNER, recordRun, request, startBackend, stopBackend, unavailable, type TestProject } from "./helpers";

type Role = "owner" | "ingest" | "read" | "read+content" | "runner" | "gate" | "none";

describe.each(backends)("scoped keys on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let project: TestProject;
  let other: TestProject;
  let run: RunArtifact;
  let foreign: RunArtifact;
  let keys: Record<Role, string | undefined>;

  beforeEach(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    project = await newProject();
    other = await newProject("other");
    [run, foreign] = [await recordRun(project), await recordRun(other)];
    keys = {
      owner: OWNER, ingest: project.ingestKey, none: undefined,
      read: (await credential(project.id, "read")).key,
      "read+content": (await credential(project.id, "read", true)).key,
      runner: (await credential(project.id, "runner")).key,
      gate: (await credential(project.id, "gate")).key,
    };
  });
  afterEach(async () => {
    if (!unavailable(postgres)) await stopBackend(server, postgres);
  });

  const PROJECT_CAPABILITIES: Record<string, Role[]> = {
    PROJECT_READ: ["owner", "read", "read+content", "runner", "gate"],
    PROJECT_EVALUATE: ["owner", "gate"],
    PROJECT_CONTENT: ["owner", "read+content", "runner"],
    RESULT_SUBMIT: ["owner", "runner"],
  };

  only("refuses every key at every route that is not its own, and changes nothing", async () => {
    const before = JSON.stringify([await getRunStore().getRun(run.identity.run_id), await getRunStore().getRun(foreign.identity.run_id)]);
    const wrong: string[] = [];
    for (const route of ROUTE_SECURITY_INVENTORY) {
      if (["PUBLIC", "HEALTH_PUBLIC", "INGEST"].includes(route.capability) || route.pathPattern.startsWith("/api/auth")) continue;
      const file = join(process.cwd(), "app", route.pathPattern, "route.ts");
      const handlers = await import(/* @vite-ignore */ pathToFileURL(file).href) as Record<string, (r: Request, c: unknown) => Promise<Response>>;
      const values: Record<string, string> = { runId: run.identity.run_id, projectId: project.id };
      const params = Object.fromEntries([...route.pathPattern.matchAll(/\[(\w+)\]/g)].map(([, name]) => [name!, values[name!] ?? "x"]));
      const path = route.pathPattern.replace(/\[(\w+)\]/g, (_, name: string) => params[name]!);
      for (const method of route.methods) {
        for (const role of ["ingest", "read", "read+content", "runner", "gate", "none"] as const) {
          if (PROJECT_CAPABILITIES[route.capability]?.includes(role)) continue;
          const response = await handlers[method]!(request(path, keys[role], method === "GET" ? undefined : {}, method), { params: Promise.resolve(params) });
          if (![401, 403].includes(response.status)) wrong.push(`${role} ${method} ${path}: ${response.status}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(JSON.stringify([await getRunStore().getRun(run.identity.run_id), await getRunStore().getRun(foreign.identity.run_id)])).toBe(before);
  });

  only("lets project credentials read their own project, and answers for another one as if it did not exist", async () => {
    for (const role of ["read", "read+content", "runner", "gate"] as const) {
      for (const get of [reliability, eligibility]) {
        expect((await get(request("/x", keys[role]), context(run.identity.run_id))).status, role).toBe(200);
        const theirs = await answer(await get(request("/x", keys[role]), context(foreign.identity.run_id)));
        const missing = await answer(await get(request("/x", keys[role]), context("no-such-run")));
        expect([theirs.status, missing.status]).toEqual([404, 404]);
        expect(JSON.stringify(theirs.body).replaceAll(foreign.identity.run_id, "?")).toBe(JSON.stringify(missing.body).replaceAll("no-such-run", "?"));
      }
      const listed = await answer(await listRuns(request("/api/runs", keys[role])));
      expect((listed.body as unknown as { runs: Array<{ project_id: string }> }).runs.map((r) => r.project_id)).toEqual([project.id]);
      expect((await listRuns(request(`/api/runs?projectId=${other.id}`, keys[role]))).status).toBe(404);
    }
    expect((await detail(request("/x", keys["read+content"]), context(foreign.identity.run_id))).status).toBe(404);
  });

  only("shows no recorded content to a key without that scope", async () => {
    // Values that appear in the recording of the reference agent.
    const secrets = ["private summary", "Plan the transfer", "synthetic", "Fetch, decide, transfer", "T-1"];
    const texts = await Promise.all([
      listRuns(request("/api/runs", keys.read)), reliability(request("/x", keys.read), context(run.identity.run_id)), eligibility(request("/x", keys.read), context(run.identity.run_id)),
    ].map(async (response) => (await response).text()));
    for (const text of texts) for (const secret of secrets) expect(text).not.toContain(secret);
    expect(await (await detail(request("/x", keys["read+content"]), context(run.identity.run_id))).text()).toContain("private summary");
    expect((await detail(request("/x", keys.read), context(run.identity.run_id))).status).toBe(403);
  });

  only("refuses a revoked, an expired and an altered key at once", async () => {
    const issued = await credential(project.id, "read");
    const read = async (key: string) => (await reliability(request("/x", key), context(run.identity.run_id))).status;
    expect(await read(issued.key)).toBe(200);
    await revokeCredential(project.id, issued.credential.credential_id);
    expect(await read(issued.key)).toBe(401);
    const expired = await issueCredential({ projectId: project.id, role: "read", label: "old", expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await read(expired.key)).toBe(401);
    expect(await read(`${keys.read!.slice(0, -1)}${keys.read!.endsWith("0") ? "1" : "0"}`)).toBe(401);
  });

  only("does not accept a bad project key where a local server needs none", async () => {
    delete process.env["REEPROV_ACCESS_KEY"];
    const mode = process.env["REEPROV_MODE"];
    process.env["REEPROV_MODE"] = "personal_local";
    try {
      expect((await reliability(request("/x", undefined), context(run.identity.run_id))).status).toBe(200);
      expect((await reliability(request("/x", "ree_read_invented"), context(run.identity.run_id))).status).toBe(401);
      expect((await credentialsList(request("/x", keys.runner), { params: Promise.resolve({ projectId: project.id }) })).status).toBe(403);
    } finally {
      if (mode === undefined) delete process.env["REEPROV_MODE"];
      else process.env["REEPROV_MODE"] = mode;
    }
  });

  only("shows a new key once, never its hash, and takes no private signing key", async () => {
    const at = { params: Promise.resolve({ projectId: project.id }) };
    const issued = await answer(await credentialsIssue(request("/x", OWNER, { role: "read", label: "app" }), at));
    const key = (issued.body as unknown as { key: string }).key;
    expect(issued.status).toBe(201);
    const listed = await (await credentialsList(request("/x", OWNER), at)).text();
    expect(listed).toContain("app");
    expect(listed).not.toContain(key);
    expect(listed).not.toContain("key_hash");
    const { privateKeyPem } = generateRunnerKey();
    const response = await keysRegister(request("/x", OWNER, { name: "r", public_key: privateKeyPem }), at);
    const text = await response.text();
    expect(response.status, text).toBe(400);
    expect(text).not.toContain(privateKeyPem.split("\n")[1]!);
    expect((await credentialsIssue(request("/x", OWNER, { role: "read", label: "x" }), { params: Promise.resolve({ projectId: "no-such-project" }) })).status).toBe(404);
  });

  only("ends every key of a project with the project", async () => {
    const response = await deleteProject(request(`/api/projects/${project.id}?confirmation=${project.id}`, OWNER, undefined, "DELETE"), { params: Promise.resolve({ projectId: project.id }) });
    expect(response.status, await response.clone().text()).toBe(200);
    for (const role of ["read", "read+content", "runner"] as const) {
      expect((await reliability(request("/x", keys[role]), context(run.identity.run_id))).status, role).toBe(401);
    }
    expect((await reliability(request("/x", OWNER), context(foreign.identity.run_id))).status).toBe(200);
  });

  only("keeps a browser session revoked after a restart", async () => {
    const token = createSessionToken();
    expect(await verifySession(token)).not.toBeNull();
    await revokeSession(token);
    // A restarted or second server has nothing in memory.
    vi.resetModules();
    const fresh = await import("@/lib/auth/session");
    expect(fresh.verifySessionToken(token)).not.toBeNull();
    expect(await fresh.verifySession(token)).toBeNull();
    if (postgres) await (await import("@/lib/db/client")).closeDb();
  });
});
