import { createServer } from "node:http";
import { POST } from "@/app/api/v1/traces/route";

export async function listenOtlpReceiver(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const path = req.url?.split("?")[0] ?? "";
    if (req.method !== "POST" || (path !== "/v1/traces" && path !== "/api/v1/traces")) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      void (async () => {
        try {
          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) headers.set(key, value.join(", "));
            else if (value) headers.set(key, value);
          }
          const body = new Uint8Array(Buffer.concat(chunks));
          const response = await POST(new Request("http://127.0.0.1/v1/traces", {
            method: "POST",
            headers,
            body,
            duplex: "half",
          } as RequestInit));
          res.statusCode = response.status;
          response.headers.forEach((val, key) => res.setHeader(key, val));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
          res.statusCode = 500;
          res.end(error instanceof Error ? error.message : "otlp_proxy_error");
        }
      })();
    });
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
