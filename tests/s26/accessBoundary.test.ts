/** Loopback trust must not be grantable by request headers a remote caller controls. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { useTempStore, ACCESS_KEY } from "./helpers";

const KEYS = ["REEPROV_MODE", "AGENTPULSE_MODE", "REEPROV_HOST", "AGENTPULSE_HOST", "AGENTPULSE_ACCESS_KEY", "AGENTPULSE_CI_TOKEN", "REEPROV_ACCESS_KEY"];
let saved: Record<string, string | undefined>;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  ({ cleanup } = await useTempStore());
});
afterEach(async () => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  await cleanup();
});

const call = (headers: Record<string, string>, url = "http://ci.internal:3000/api/runs") =>
  authorizeRequest(new Request(url, { headers }), { capability: "DASHBOARD_WRITE" });

describe("headless_ci", () => {
  beforeEach(() => { process.env["REEPROV_MODE"] = "headless_ci"; });

  it("does not accept a spoofed X-Forwarded-For when an access key is configured", async () => {
    await expect(call({ host: "ci.internal:3000", "x-forwarded-for": "127.0.0.1" })).rejects.toMatchObject({ status: 401 });
    await expect(call({ host: "127.0.0.1:3000" })).rejects.toMatchObject({ status: 401 });
  });
  it("accepts the canonical REEPROV_ACCESS_KEY", async () => {
    await expect(call({ host: "ci.internal:3000", "x-reeprov-key": ACCESS_KEY })).resolves.toMatchObject({ authorized: true });
  });
  it("without a key, refuses every request on a non-loopback binding", async () => {
    delete process.env["REEPROV_ACCESS_KEY"];
    process.env["REEPROV_HOST"] = "0.0.0.0";
    await expect(call({ host: "127.0.0.1:3000", "x-forwarded-for": "127.0.0.1" })).rejects.toMatchObject({ status: 401 });
  });
  it("without a key, keeps working on a loopback binding", async () => {
    delete process.env["REEPROV_ACCESS_KEY"];
    await expect(call({ host: "127.0.0.1:3000" }, "http://127.0.0.1:3000/api/runs")).resolves.toMatchObject({ authorized: true });
  });
});

describe("personal_local without an access key", () => {
  beforeEach(() => { delete process.env["REEPROV_ACCESS_KEY"]; });

  it("refuses a rebound DNS name even when the socket peer is loopback", async () => {
    await expect(call({ host: "attacker.example:3000", "x-forwarded-for": "127.0.0.1" })).rejects.toMatchObject({ status: 403 });
  });
  it("accepts localhost, 127.0.0.1 and ::1", async () => {
    for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000"]) {
      await expect(call({ host, "x-forwarded-for": "::1" }, "http://localhost:3000/api/runs")).resolves.toMatchObject({ authorized: true });
    }
  });
});
