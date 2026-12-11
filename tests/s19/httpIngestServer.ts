import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { POST as startRun } from "@/app/api/runs/start/route";
import { POST as completeRun } from "@/app/api/runs/complete/route";
import { POST as failRun } from "@/app/api/runs/fail/route";
import { POST as postEvents } from "@/app/api/traces/events/route";
import { POST as postBoundaries } from "@/app/api/traces/boundaries/route";
import { POST as otlpExport } from "@/app/api/v1/traces/route";
import { GET as getCheckpoints, POST as postCheckpoint } from "@/app/api/runs/[runId]/checkpoints/route";

type Handler = (request: Request, ctx: { params: Promise<{ runId: string }> }) => Promise<Response>;

const routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [
  { method: "POST", pattern: /^\/api\/runs\/start$/, handler: (r) => startRun(r) },
  { method: "POST", pattern: /^\/api\/runs\/complete$/, handler: (r) => completeRun(r) },
  { method: "POST", pattern: /^\/api\/runs\/fail$/, handler: (r) => failRun(r) },
  { method: "POST", pattern: /^\/api\/traces\/events$/, handler: (r) => postEvents(r) },
  { method: "POST", pattern: /^\/api\/traces\/boundaries$/, handler: (r) => postBoundaries(r) },
  { method: "POST", pattern: /^\/v1\/traces$/, handler: (r) => otlpExport(r) },
  { method: "POST", pattern: /^\/api\/v1\/traces$/, handler: (r) => otlpExport(r) },
  { method: "POST", pattern: /^\/api\/runs\/([^/]+)\/checkpoints$/, handler: postCheckpoint as Handler },
  { method: "GET", pattern: /^\/api\/runs\/([^/]+)\/checkpoints$/, handler: getCheckpoints as Handler },
];

function collect(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export async function listenIngestHttp(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const method = (req.method ?? "GET").toUpperCase();
    const route = routes.find((r) => r.method === method && r.pattern.test(path));
    if (!route) {
      res.statusCode = 404;
      res.end(`no route ${method} ${path}`);
      return;
    }
    void (async () => {
      try {
        const raw = await collect(req);
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (Array.isArray(value)) headers.set(key, value.join(", "));
          else if (value) headers.set(key, value);
        }
        const runId = decodeURIComponent(path.match(route.pattern)?.[1] ?? "");
        const request = new Request(`http://127.0.0.1${path}`, {
          method,
          headers,
          body: method === "GET" || method === "HEAD" ? undefined : new Uint8Array(raw),
          duplex: "half",
        } as RequestInit);
        const response = await route.handler(request, { params: Promise.resolve({ runId }) });
        res.statusCode = response.status;
        response.headers.forEach((val, key) => res.setHeader(key, val));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        res.statusCode = 500;
        res.end(error instanceof Error ? error.message : "ingest_proxy_error");
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve());
    server.on("error", reject);
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())),
  };
}
