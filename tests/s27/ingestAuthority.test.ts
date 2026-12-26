/** D10: what requireIngestKey() promised, held by the function that routes really call. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requireIngestAuth } from "@/lib/db/getStores";
import { ACCESS_KEY, INGEST_KEY, useTempStore } from "../s26/helpers";

let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ cleanup } = await useTempStore());
  process.env["REEPROV_MODE"] = "self_hosted";
});
afterEach(async () => {
  delete process.env["REEPROV_MODE"];
  await cleanup();
});

const send = (headers: Record<string, string>) =>
  requireIngestAuth(new Request("http://studio.test/api/runs/start", { method: "POST", headers }), "POST /api/runs/start");

describe("ingest authority", () => {
  it("accepts the deployment ingest key in either header", async () => {
    await expect(send({ "x-reeprov-key": INGEST_KEY })).resolves.toBeDefined();
    await expect(send({ authorization: `Bearer ${INGEST_KEY}` })).resolves.toBeDefined();
  });

  it("refuses a missing or wrong key with 401", async () => {
    for (const headers of [{}, { "x-reeprov-key": "wrong" }, { "x-reeprov-key": `${INGEST_KEY}x` }] as Array<Record<string, string>>) {
      await expect(send(headers)).rejects.toMatchObject({ status: 401 });
    }
  });

  it("does not accept the access key where an ingest key is configured", async () => {
    await expect(send({ "x-reeprov-key": ACCESS_KEY })).rejects.toMatchObject({ status: 401 });
  });

  it("falls back to the access key only in personal_local", async () => {
    delete process.env["REEPROV_INGEST_KEY"];
    await expect(send({ "x-reeprov-key": ACCESS_KEY })).rejects.toMatchObject({ status: 401 });
    process.env["REEPROV_MODE"] = "personal_local";
    await expect(send({ "x-reeprov-key": ACCESS_KEY })).resolves.toBeDefined();
  });

  it("refuses everything when no key is configured", async () => {
    delete process.env["REEPROV_INGEST_KEY"];
    delete process.env["REEPROV_ACCESS_KEY"];
    await expect(send({ "x-reeprov-key": "anything" })).rejects.toMatchObject({ status: 401 });
  });
});
