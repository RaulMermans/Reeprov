import { get } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

/** Probe the real HTTP backend, not merely an open TCP socket. */
export function probeBackend(port, timeoutMs = 1000) {
  return new Promise(resolve => {
    const req = get({ hostname: "127.0.0.1", port, path: "/api/health", timeout: timeoutMs }, res => {
      res.on("error", () => resolve(false));
      res.on("aborted", () => resolve(false));
      res.on("end", () => resolve(res.statusCode === 200));
      res.resume();
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

/** Do not advertise readiness until the backend actually answers HTTP. */
export async function waitForBackend({ port, timeoutMs = 90000, retryMs = 250, probe = probeBackend }) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await probe(port, Math.max(1, Math.min(1000, deadline - Date.now())))) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(retryMs, remaining));
  } while (Date.now() < deadline);
  throw new Error("Next.js health endpoint did not become ready");
}
