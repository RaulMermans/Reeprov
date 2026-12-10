import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as startRun } from "@/app/api/runs/start/route";
import { GET as getRuns } from "@/app/api/runs/route";
import { POST as rotateKey, DELETE as revokeKey } from "@/app/api/projects/[projectId]/ingest-key/route";
import { POST as createProject } from "@/app/api/projects/route";
import { GET as getSession } from "@/app/api/auth/session/route";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];
const originalMode = process.env["AGENTPULSE_MODE"];

const OPERATOR = "operator-access-key";

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s151-cred-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  delete process.env["AGENTPULSE_INGEST_KEY"];
  delete process.env["REEPROV_INGEST_KEY"];
  process.env["AGENTPULSE_ACCESS_KEY"] = OPERATOR;
  process.env["AGENTPULSE_MODE"] = "self_hosted";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_INGEST_KEY"] = originalIngest;
  process.env["AGENTPULSE_ACCESS_KEY"] = originalAccess;
  process.env["AGENTPULSE_MODE"] = originalMode;
  await rm(tmpDir, { recursive: true, force: true });
});

function json(path: string, body: unknown, key: string, method = "POST") {
  return new Request(`http://127.0.0.1:3000${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-reeprov-key": key,
      host: "127.0.0.1:3000",
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
}

function ctx(projectId: string) {
  return { params: Promise.resolve({ projectId }) };
}

async function provision(id: string) {
  const created = await createProject(json("/api/projects", {
    id,
    name: id,
    language: "other",
  }, OPERATOR) as never);
  expect(created.status).toBe(201);
  return created.json() as Promise<{ project: { id: string }; rawIngestKey: string }>;
}

describe("project-scoped ingest credential lifecycle", () => {
  it("ingests into the assigned project and rejects cross-project use", async () => {
    const a = await provision("proj-a");
    const b = await provision("proj-b");
    const ok = await startRun(json("/api/runs/start", {
      run_id: "a-run",
      project_id: "proj-a",
      project_name: "A",
      workflow_id: "main",
      summary: "ok",
    }, a.rawIngestKey));
    expect(ok.status).toBe(201);
    const cross = await startRun(json("/api/runs/start", {
      run_id: "b-run",
      project_id: "proj-b",
      project_name: "B",
      workflow_id: "main",
      summary: "nope",
    }, a.rawIngestKey));
    expect(cross.status).toBeGreaterThanOrEqual(400);
    const withB = await startRun(json("/api/runs/start", {
      run_id: "b-run",
      project_id: "proj-b",
      project_name: "B",
      workflow_id: "main",
      summary: "ok",
    }, b.rawIngestKey));
    expect(withB.status).toBe(201);
  });

  it("cannot authenticate as a Studio operator or list runs", async () => {
    const a = await provision("proj-ops");
    const session = await getSession(json("/api/auth/session", {}, a.rawIngestKey, "GET"));
    expect(session.status).toBeLessThan(500);
    const listed = await getRuns(json("/api/runs", {}, a.rawIngestKey, "GET"));
    expect(listed.status).toBe(403);
    const rotate = await rotateKey(json("/api/projects/proj-ops/ingest-key", {}, a.rawIngestKey), ctx("proj-ops"));
    expect(rotate.status).toBe(403);
  });

  it("rejects unauthorized rotation and revocation", async () => {
    await provision("proj-authz");
    const rotate = await rotateKey(json("/api/projects/proj-authz/ingest-key", {}, "wrong"), ctx("proj-authz"));
    expect(rotate.status).toBe(401);
    const revoke = await revokeKey(json("/api/projects/proj-authz/ingest-key", {}, "wrong", "DELETE"), ctx("proj-authz"));
    expect(revoke.status).toBe(401);
  });

  it("rotation invalidates the previous key and the replacement works", async () => {
    const a = await provision("proj-rot");
    const rotated = await rotateKey(json("/api/projects/proj-rot/ingest-key", {}, OPERATOR), ctx("proj-rot"));
    expect(rotated.status).toBe(200);
    const body = await rotated.json() as { rawIngestKey: string };
    expect(body.rawIngestKey).toMatch(/^ree_live_/);
    expect(JSON.stringify(body)).not.toContain(a.rawIngestKey);
    const old = await startRun(json("/api/runs/start", {
      project_id: "proj-rot",
      project_name: "rot",
      workflow_id: "main",
      summary: "old",
    }, a.rawIngestKey));
    expect(old.status).toBe(401);
    const neu = await startRun(json("/api/runs/start", {
      project_id: "proj-rot",
      project_name: "rot",
      workflow_id: "main",
      summary: "new",
    }, body.rawIngestKey));
    expect(neu.status).toBe(201);
  });

  it("revocation prevents further ingest", async () => {
    const a = await provision("proj-rev");
    const revoked = await revokeKey(json("/api/projects/proj-rev/ingest-key", {}, OPERATOR, "DELETE"), ctx("proj-rev"));
    expect(revoked.status).toBe(200);
    const after = await startRun(json("/api/runs/start", {
      project_id: "proj-rev",
      project_name: "rev",
      workflow_id: "main",
      summary: "gone",
    }, a.rawIngestKey));
    expect(after.status).toBe(401);
  });

  it("rejects missing and malformed credentials", async () => {
    await provision("proj-mal");
    const missing = await startRun(new Request("http://127.0.0.1:3000/api/runs/start", {
      method: "POST",
      headers: { "content-type": "application/json", host: "127.0.0.1:3000" },
      body: JSON.stringify({ project_id: "proj-mal", project_name: "m", workflow_id: "main", summary: "x" }),
    }));
    expect(missing.status).toBe(401);
    const malformed = await startRun(json("/api/runs/start", {
      project_id: "proj-mal",
      project_name: "m",
      workflow_id: "main",
      summary: "x",
    }, "not-a-key"));
    expect(malformed.status).toBe(401);
  });

  it("concurrent rotation leaves exactly one valid replacement", async () => {
    const a = await provision("proj-race");
    const [r1, r2] = await Promise.all([
      rotateKey(json("/api/projects/proj-race/ingest-key", {}, OPERATOR), ctx("proj-race")),
      rotateKey(json("/api/projects/proj-race/ingest-key", {}, OPERATOR), ctx("proj-race")),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const k1 = (await r1.json() as { rawIngestKey: string }).rawIngestKey;
    const k2 = (await r2.json() as { rawIngestKey: string }).rawIngestKey;
    const old = await startRun(json("/api/runs/start", {
      project_id: "proj-race",
      project_name: "race",
      workflow_id: "main",
      summary: "old",
    }, a.rawIngestKey));
    expect(old.status).toBe(401);
    const n1 = await startRun(json("/api/runs/start", {
      run_id: "race-1",
      project_id: "proj-race",
      project_name: "race",
      workflow_id: "main",
      summary: "k1",
    }, k1));
    const n2 = await startRun(json("/api/runs/start", {
      run_id: "race-2",
      project_id: "proj-race",
      project_name: "race",
      workflow_id: "main",
      summary: "k2",
    }, k2));
    const accepted = [n1.status, n2.status].filter((s) => s === 201).length;
    expect(accepted).toBe(1);
  });
});
