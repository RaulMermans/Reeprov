/**
 * The suite runs with `isolate: false`, so test files share one process.
 * Snapshot process.env before each file and restore it afterwards so an
 * environment change in one file can never alter another file's results.
 */
import { afterAll, beforeAll, vi } from "vitest";
import { setSocketPeerReader } from "@/lib/auth/socketPeer";

let snapshot: Record<string, string | undefined> = {};

beforeAll(() => {
  snapshot = { ...process.env };
  // Tests call route handlers directly, without a socket: they are local callers.
  setSocketPeerReader(() => "127.0.0.1");
});

afterAll(() => {
  vi.unstubAllGlobals(); // A stubbed fetch would reach the next file.
  for (const key of Object.keys(process.env)) {
    if (!(key in snapshot)) delete process.env[key];
  }
  Object.assign(process.env, snapshot);
});
