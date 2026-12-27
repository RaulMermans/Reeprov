/** A body that is damaged, or has values of the wrong type, is the sender's mistake at every route: a 4xx, and nothing about the inside. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ROUTE_SECURITY_INVENTORY } from "@/lib/auth/routeInventory";
import { getRunStore } from "@/lib/db/getStores";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { backends, newProject, OWNER, recordRun, startBackend, stopBackend, unavailable } from "../s29/helpers";

type Handler = (r: Request, c: unknown) => Promise<Response>;
const DAMAGED = ["{", '{"a":', "null", "[1]", '"text"', "7", "\u0000", "{'a': 1}"];
const WRONG = [5, "", "nothing like it", true, null, {}, [], [null], [5], { a: { b: 1 } }];

/** Routes with a JSON body, and the names of the fields that their files mention. */
const routes = ROUTE_SECURITY_INVENTORY.flatMap((route) => route.methods.filter((m) => m !== "GET" && m !== "DELETE").map((method) => {
  const file = join(process.cwd(), "app", route.pathPattern, "route.ts");
  const source = readFileSync(file, "utf8");
  const names = [...source.matchAll(/\b([a-z][a-z_]*[a-zA-Z]*)\b(?=\??:| [,=}]|,|\n|"\])/g)].map((m) => m[1]!);
  return { ...route, method, file, readsJson: /read(Optional)?Json|decodeOtlp|importProject/.test(source), names: [...new Set(names)] };
}));
/** Without a body these do their work, so an empty or partial one is no mistake. */
const DOES_WORK = ["/api/demo", "/api/runs/demo"];

describe.each(backends)("malformed requests on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let ids: Record<string, string>;
  beforeAll(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    const project = await newProject();
    ids = { projectId: project.id, runId: (await recordRun(project)).identity.run_id };
  });
  afterAll(async () => { if (!unavailable(postgres)) await stopBackend(server, postgres); });

  const send = async (route: (typeof routes)[number], body: string, key: string | null = OWNER) => {
    const handlers = await import(/* @vite-ignore */ pathToFileURL(route.file).href) as Record<string, Handler>;
    const params = Object.fromEntries([...route.pathPattern.matchAll(/\[(\w+)\]/g)].map(([, name]) => [name!, ids[name!] ?? "x"]));
    const path = route.pathPattern.replace(/\[(\w+)\]/g, (_, name: string) => params[name]!);
    const request = new Request(`http://127.0.0.1:3000${path}`, {
      method: route.method, body, headers: { "content-type": "application/json", host: "127.0.0.1:3000", ...(key ? { "x-reeprov-key": key, "x-reeprov-project-id": ids["projectId"]! } : {}) },
    });
    const response = await handlers[route.method]!(request, { params: Promise.resolve(params) });
    return { status: response.status, text: await response.text(), name: `${route.method} ${route.pathPattern}` };
  };

  only("a damaged body gets a 4xx at every route that reads one", async () => {
    const wrong: string[] = [];
    const reading = routes.filter((r) => r.readsJson);
    expect(reading.length).toBeGreaterThan(35);
    for (const route of reading) {
      for (const body of DAMAGED) {
        const { status, text, name } = await send(route, body);
        if (status < 400 || status >= 500) wrong.push(`${name} ${JSON.stringify(body)}: ${status}`);
        if (/SyntaxError|Unexpected token|at \/|node_modules|\.ts:/.test(text)) wrong.push(`${name} answers with internals: ${text.slice(0, 100)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  only("the key is checked before the body", async () => {
    const wrong: string[] = [];
    for (const route of routes.filter((r) => r.readsJson && r.pathPattern !== "/api/auth/unlock")) {
      const { status, name } = await send(route, "{", null);
      if (status !== 401 && status !== 403) wrong.push(`${name}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });

  only("values of the wrong type never cause a server error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = (await getRunStore().getRun(ids["runId"]!))!;
    const wrong: string[] = [];
    for (const route of routes.filter((r) => r.readsJson && !DOES_WORK.includes(r.pathPattern))) {
      for (const value of WRONG) {
        const { status, name } = await send(route, JSON.stringify(Object.fromEntries(route.names.map((n) => [n, value]))));
        if (status >= 500) wrong.push(`${name} with ${JSON.stringify(value)}: ${status}`);
      }
    }
    errors.mockRestore();
    expect(wrong).toEqual([]);
    expect((await getRunStore().getRun(ids["runId"]!))!.traceEvents).toEqual(before.traceEvents);
  });

  only("a project id that is taken is a conflict, and the damaged unlock request opens nothing", async () => {
    const again = await send(routes.find((r) => r.pathPattern === "/api/projects")!, JSON.stringify({ name: "again", id: ids["projectId"] }));
    expect([again.status, JSON.parse(again.text).error]).toEqual([409, "project_exists"]);
    const unlock = await send(routes.find((r) => r.pathPattern === "/api/auth/unlock")!, JSON.stringify({ accessKey: 5 }), null);
    expect(unlock.status).toBe(401);
  });
});
