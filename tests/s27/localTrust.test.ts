/** D15: only the socket can make a request local. Nothing in the request can. */
import { createServer, request as httpRequest, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { isLoopbackRequest } from "@/lib/auth/operatingMode";
import { SOCKET_PEER_HEADER, setSocketPeerReader } from "@/lib/auth/socketPeer";
import { watchSocketPeers } from "@/lib/auth/watchSocketPeers";

const LOCAL = { host: "127.0.0.1:3000" };
const from = (peer: string | null, headers: Record<string, string> = LOCAL) => {
  setSocketPeerReader(() => peer);
  return isLoopbackRequest(new Request("http://127.0.0.1:3000/api/runs", { headers }));
};

const KEYS = ["REEPROV_MODE", "AGENTPULSE_MODE", "REEPROV_HOST", "AGENTPULSE_HOST", "REEPROV_ACCESS_KEY", "AGENTPULSE_ACCESS_KEY"];
let saved: Array<[string, string | undefined]>;
beforeEach(() => {
  saved = KEYS.map((key) => [key, process.env[key]]);
  for (const key of KEYS) delete process.env[key];
});
afterEach(() => {
  setSocketPeerReader(() => "127.0.0.1");
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("a local request", () => {
  it("comes from an IPv4, IPv6 or mapped loopback peer", () => {
    for (const peer of ["127.0.0.1", "127.8.8.8", "::1", "::ffff:127.0.0.1"]) expect(from(peer), peer).toBe(true);
    expect(from("::1", { host: "[::1]:3000" })).toBe(true);
    expect(from("127.0.0.1", { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" })).toBe(true);
  });

  it("is never established by headers", () => {
    const forged = { ...LOCAL, "x-forwarded-for": "127.0.0.1", "x-real-ip": "127.0.0.1", [SOCKET_PEER_HEADER]: "127.0.0.1" };
    for (const peer of ["203.0.113.7", "10.0.0.2", "::ffff:10.0.0.2", "2001:db8::1", "", null]) expect(from(peer, forged), String(peer)).toBe(false);
  });

  it("is refused when the server does not know its peers", () => {
    setSocketPeerReader(undefined);
    expect(isLoopbackRequest(new Request("http://127.0.0.1:3000/", { headers: LOCAL }))).toBe(false);
  });

  it("loses trust through a proxy, a rebound name, another site or a public binding", () => {
    const refused: Array<Record<string, string>> = [
      { host: "attacker.example" },
      { ...LOCAL, "x-forwarded-for": "127.0.0.1, 203.0.113.7" },
      { ...LOCAL, "x-real-ip": "203.0.113.7" },
      { ...LOCAL, "x-forwarded-host": "studio.example" },
      { ...LOCAL, forwarded: "for=127.0.0.1" },
      { ...LOCAL, origin: "https://attacker.example" },
      { ...LOCAL, origin: "null" },
      { ...LOCAL, "sec-fetch-site": "cross-site" },
    ];
    for (const headers of refused) expect(from("127.0.0.1", headers), JSON.stringify(headers)).toBe(false);
    process.env["REEPROV_HOST"] = "0.0.0.0";
    expect(from("127.0.0.1")).toBe(false);
  });

  it("is what personal_local and a keyless headless_ci require", async () => {
    const call = () => authorizeRequest(new Request("http://127.0.0.1:3000/api/runs", { headers: LOCAL }), { capability: "DASHBOARD_WRITE" });
    for (const [mode, status] of [["personal_local", 403], ["headless_ci", 401]] as const) {
      process.env["REEPROV_MODE"] = mode;
      setSocketPeerReader(() => "203.0.113.7");
      await expect(call(), mode).rejects.toMatchObject({ status });
      setSocketPeerReader(() => "127.0.0.1");
      await expect(call(), mode).resolves.toMatchObject({ authorized: true });
    }
  });
});

describe("the peer Node reports", () => {
  let server: Server;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const headers = Object.entries(req.headers).map(([name, value]) => [name, String(value)] as [string, string]);
      res.end(String(isLoopbackRequest(new Request("http://127.0.0.1/", { headers }))));
    });
    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  });
  afterAll(() => void server.close());
  beforeEach(() => {
    setSocketPeerReader(undefined);
    watchSocketPeers();
  });

  const ask = (address: string, headers: Record<string, string> = {}) => new Promise<string>((resolve, reject) => {
    httpRequest({ host: address, port: (server.address() as AddressInfo).port, headers: { ...LOCAL, ...headers } }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk)).on("end", () => resolve(text));
    }).on("error", reject).end();
  });
  const external = Object.values(networkInterfaces()).flat().find((a) => a?.family === "IPv4" && !a.internal)?.address;

  it("trusts a loopback connection", async () => {
    expect(await ask("127.0.0.1")).toBe("true");
  });

  it.skipIf(!external)("refuses a connection from the network, whatever it claims", async () => {
    expect(await ask(external!)).toBe("false");
    expect(await ask(external!, { [SOCKET_PEER_HEADER]: "127.0.0.1", "x-forwarded-for": "127.0.0.1" })).toBe("false");
  });
});
