/** What an outside application is told about the API is what its keys really open. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as contracts } from "@/app/api/contracts/route";
import { ROUTE_SECURITY_INVENTORY } from "@/lib/auth/routeInventory";
import { answer, credential, newProject, request, startBackend, stopBackend, type TestProject } from "../s29/helpers";
import type { InProcessReeprov } from "../s13/inProcessReeprov";

interface Endpoint { path: string; methods: string[]; keys: string[] }

describe("GET /api/contracts", () => {
  let server: InProcessReeprov;
  let project: TestProject;
  beforeAll(async () => { server = await startBackend(false); project = await newProject(); });
  afterAll(() => stopBackend(server, false));
  const get = async (key?: string) => answer(await contracts(request("/api/contracts", key)));

  it("answers every project credential, and nobody without one", async () => {
    for (const role of ["read", "runner", "gate"] as const) expect((await get((await credential(project.id, role)).key)).status).toBe(200);
    expect((await get()).status).toBe(401);
    expect((await get(project.ingestKey)).status).toBe(403);
  });

  it("lists the routes for project keys and no route of the owner", async () => {
    const { body } = await get((await credential(project.id, "read")).key);
    expect(body).toMatchObject({ api: { version: "1", server_version: expect.stringMatching(/^\d+\.\d+\.\d+/) }, archive: { format: "reeprov.project", version: "2.0" }, boundary: { version: "1.0" } });
    const listed = (body["endpoints"] as Endpoint[]).flatMap((e) => e.methods.map((m) => `${m} ${e.path}`));
    for (const path of ["POST /api/runs/start", "GET /api/runs/{runId}/reliability", "POST /api/regressions/gate", "GET /api/health"]) expect(listed).toContain(path);
    const owners = ROUTE_SECURITY_INVENTORY.filter((r) => /^(DASHBOARD|ADMIN|PUBLIC)/.test(r.capability)).flatMap((r) => r.methods.map((m) => `${m} ${r.pathPattern.replace(/\[(\w+)\]/g, "{$1}")}`));
    expect(listed.filter((name) => owners.includes(name))).toEqual([]);
  });
});
