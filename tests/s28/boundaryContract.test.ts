/** D24: every documented wire format of a boundary means the same, and nothing is lost in silence. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as postBoundaries } from "@/app/api/traces/boundaries/route";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { buildReplayPlan } from "@/lib/core/replay/planner";
import { startInProcessReeprov, INGEST_KEY, type InProcessReeprov } from "../s13/inProcessReeprov";
import { ReeprovClient } from "@/packages/client-typescript/src/index";

type Json = Record<string, unknown>;
const contract = JSON.parse(readFileSync("tests/fixtures/boundary-contract/v1.json", "utf8")) as {
  equivalent: Record<string, Json>;
  published: Record<string, Json>;
  rejected: Record<string, { code: string; mentions: string; record: Json }>;
  not_replayable: Record<string, { code: string; record: Json }>;
};

let srv: InProcessReeprov;
let runs = 0;
beforeEach(async () => { srv = await startInProcessReeprov(); });
afterEach(() => srv.restore());

async function send(record: Json) {
  const client = new ReeprovClient({ url: "http://reeprov.test", ingestKey: INGEST_KEY, projectId: "contract", workflowId: "w", failOpen: false });
  const { run_id } = await client.startRun({ summary: "contract", run_id: `run_contract_${runs++}` });
  const response = await postBoundaries(new Request("http://reeprov.test/api/traces/boundaries", {
    method: "POST",
    headers: { "content-type": "application/json", "x-reeprov-key": INGEST_KEY },
    body: JSON.stringify({ boundaries: [{ runId: run_id, ...record }] }),
  }));
  const body = await response.json() as { results: Array<{ status: string; code?: string; message?: string; replayability?: string; warnings?: unknown }> };
  return { http: response.status, result: body.results[0]!, run: (await getCanonicalRun(run_id))! };
}

describe("boundary contract", () => {
  it("stores every spelling of one record identically", async () => {
    const stored = await Promise.all(Object.entries(contract.equivalent).map(async ([name, record]) => {
      const { http, result, run } = await send(record);
      expect([name, http, result.status]).toEqual([name, 200, "ACCEPTED"]);
      const boundary = JSON.stringify(run.boundaries[0]).replaceAll(run.identity.run_id, "RUN");
      return JSON.parse(boundary) as Json;
    }));
    for (const other of stored) expect(other).toEqual(stored[0]);
    expect(stored[0]).toMatchObject({
      boundary_type: "tool_call", side_effect_class: "destructive", dependency_identity: "tool:send_mail",
      trace_correlation_id: "tr-1", input: { content: { to: "a" } }, output: { content: { sent: true } },
    });
    expect(JSON.stringify(stored[0])).toContain("k-1");
  });

  it.each(Object.entries(contract.published))("keeps accepting %s", async (_name, record) => {
    const { http, result, run } = await send(record);
    expect([http, result.status]).toEqual([200, "ACCEPTED"]);
    expect(run.boundaries).toHaveLength(1);
    expect(run.boundaries[0]!.replayability).not.toBe("NON_REPLAYABLE");
  });

  it.each(Object.entries(contract.rejected))("rejects %s and stores nothing", async (_name, { code, mentions, record }) => {
    const { http, result, run } = await send(record);
    expect([http, result.status, result.code]).toEqual([422, "REJECTED", code]);
    expect(result.message).toContain(mentions);
    expect(run?.boundaries ?? []).toHaveLength(0);
  });

  it.each(Object.entries(contract.not_replayable))("stores %s, but never as replay evidence", async (_name, { code, record }) => {
    const { result, run } = await send(record);
    expect([result.status, result.replayability]).toEqual(["ACCEPTED", "NON_REPLAYABLE"]);
    expect(JSON.stringify(result.warnings)).toContain(code);
    expect((await buildReplayPlan(run)).replayability_verdict).toBe("NOT_REPLAYABLE");
  });

  it("scrubs secrets in every spelling", async () => {
    const secret = `sk-${"a1B2".repeat(8)}`;
    for (const record of [{ boundaryType: "tool_call" }, { boundary_type: "tool_call" }]) {
      const { run } = await send({ ...record, name: "x", input: { note: secret }, error: { message: `refused ${secret}` } });
      expect(JSON.stringify(run)).not.toContain(secret);
      expect(run.boundaries[0]!.input.redaction_status).not.toBe("none");
    }
  });
});
