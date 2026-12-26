/** Every write path must agree on identity, conflicts, completeness and terminal status. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as start } from "@/app/api/runs/start/route";
import { POST as complete } from "@/app/api/runs/complete/route";
import { POST as events } from "@/app/api/traces/events/route";
import { POST as importRun } from "@/app/api/ingest/import/route";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { getRunStore } from "@/lib/db/getStores";
import { INGEST_KEY, PG_URL, post, stopPostgres, usePostgres, useTempStore } from "./helpers";

const uniq = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const startBody = (run_id: string, project_id = "p1") => ({ run_id, project_id, project_name: project_id, workflow_id: "w", summary: "s" });
const event = (run_id: string, event_id: string, over: Record<string, unknown> = {}) => ({
  event_id, run_id, workflow_id: "w", timestamp: "2026-01-01T00:00:01.000Z", event_type: "node_completed", node_id: "n", status: "completed", ...over,
});

const suiteFor = (backend: "file" | "postgres") => () => {
  let cleanup: () => Promise<void>;
  const id = (name: string) => `${name}_${backend}_${uniq}`;
  beforeEach(async () => {
    ({ cleanup } = await useTempStore());
    if (backend === "postgres") await usePostgres();
  });
  afterEach(async () => { if (backend === "postgres") await stopPostgres(); await cleanup(); });
  const send = async (list: unknown[]) => {
    const res = await events(post("/api/traces/events", { events: list }, INGEST_KEY));
    return { http: res.status, ...(await res.json()) as { accepted: number; duplicates: number; rejected: number; results: Array<{ status: string; code?: string }> } };
  };

  it("rejects an event id reused with different content and keeps the first record", async () => {
    const run = id("conflict");
    await start(post("/api/runs/start", startBody(run), INGEST_KEY));
    expect(await send([event(run, "e1", { output_summary: "first" })])).toMatchObject({ accepted: 1 });
    expect(await send([event(run, "e1", { output_summary: "first" })])).toMatchObject({ accepted: 0, duplicates: 1, http: 200 });
    const second = await send([event(run, "e1", { output_summary: "second" })]);
    expect(second).toMatchObject({ rejected: 1, http: 422 });
    expect(second.results[0]).toMatchObject({ status: "REJECTED", code: "EVENT_ID_CONFLICT" });
    const saved = await getRunStore().getRun(run);
    expect(saved?.traceEvents.filter((e) => e.event_id === "e1").map((e) => e.output_summary)).toEqual(["first"]);
  });

  it("accepts events from the published Python SDK, which sends unset fields as null", async () => {
    const run = id("nulls");
    await start(post("/api/runs/start", startBody(run), INGEST_KEY));
    const res = await send([{
      event_id: "evt", run_id: run, workflow_id: "w", timestamp: "2026-01-01T00:00:00.258852+00:00", event_type: "tool_call_completed",
      status: "completed", node_id: null, duration_ms: null, error_message: null, metadata: { tool_name: "t", permission_class: "read_only" },
    }]);
    expect(res).toMatchObject({ http: 200, accepted: 1 });
  });

  it("stores one terminal status everywhere when a critical eval failed", async () => {
    const run = id("critical");
    await start(post("/api/runs/start", startBody(run), INGEST_KEY));
    await send([event(run, "ev", { event_type: "eval_completed", metadata: { eval_id: "safety", eval_name: "safety", passed: false, severity: "critical", type: "safety" } })]);
    const res = await complete(post("/api/runs/complete", { run_id: run }, INGEST_KEY));
    const body = await res.json() as { runRecord: { status: string } };
    expect(body.runRecord.status).toBe("failed");
    expect((await getRunStore().getRun(run))?.runRecord.status).toBe("failed");
    expect((await getCanonicalRun(run))?.execution.status).toBe("failed");
  });

  it("stores degraded everywhere when a non-critical eval failed", async () => {
    const run = id("degraded");
    await start(post("/api/runs/start", startBody(run), INGEST_KEY));
    await send([event(run, "ev", { event_type: "eval_completed", metadata: { eval_id: "quality", eval_name: "quality", passed: false, severity: "fail" } })]);
    await complete(post("/api/runs/complete", { run_id: run }, INGEST_KEY));
    expect((await getRunStore().getRun(run))?.runRecord.status).toBe("degraded");
    expect((await getCanonicalRun(run))?.execution.status).toBe("degraded");
    expect((await getRunStore().listRuns({ projectId: "p1", limit: 1000 })).find((r) => r.run_id === run)?.status).toBe("degraded");
  });

  it("does not mix runs whose ids differ only in punctuation", async () => {
    const [a, b] = [`${id("dot")}.x`, `${id("dot")}x`];
    await start(post("/api/runs/start", startBody(b, "p1"), INGEST_KEY));
    await start(post("/api/runs/start", startBody(a, "p2"), INGEST_KEY));
    expect((await getRunStore().getRun(a))?.runRecord).toMatchObject({ run_id: a, project_id: "p2" });
    expect((await getRunStore().getRun(b))?.runRecord).toMatchObject({ run_id: b, project_id: "p1" });
    expect((await getCanonicalRun(a))?.identity.project_id).toBe("p2");
    expect((await getCanonicalRun(b))?.identity.project_id).toBe("p1");
  });

  it("leaves nothing readable after a run is deleted", async () => {
    const run = id("deleted");
    await start(post("/api/runs/start", startBody(run), INGEST_KEY));
    await complete(post("/api/runs/complete", { run_id: run }, INGEST_KEY));
    expect(await getCanonicalRun(run)).not.toBeNull();
    expect(await getRunStore().deleteRun(run)).toBe(true);
    expect(await getRunStore().getRun(run)).toBeNull();
    expect(await getCanonicalRun(run)).toBeNull();
    expect(await getRunStore().deleteRun(run)).toBe(false);
  });

  it("reports dropped events on import instead of calling the run complete", async () => {
    const run = id("import");
    const res = await importRun(post("/api/ingest/import", { run_id: run, workflow_id: "w", events: [event(run, "ok"), { event_id: "broken" }] }, INGEST_KEY, { "x-reeprov-project-id": "p1" }));
    const body = await res.json() as { completeness: string; warnings: string[] };
    expect(body.warnings.join(" ")).toContain("events_rejected:1");
    expect(body.completeness).toBe("partial");
  });

  it("answers 409 when an import reuses another project's run id", async () => {
    const run = id("foreign");
    await start(post("/api/runs/start", startBody(run, "p1"), INGEST_KEY));
    const res = await importRun(post("/api/ingest/import", { run_id: run, workflow_id: "w", events: [event(run, "ok")] }, INGEST_KEY, { "x-reeprov-project-id": "p2" }));
    expect(res.status).toBe(409);
    expect((await getRunStore().getRun(run))?.runRecord.project_id).toBe("p1");
  });

  it("keeps event order and agent identity", async () => {
    const run = id("order");
    await start(post("/api/runs/start", startBody(run), INGEST_KEY));
    const at = "2026-01-01T00:00:05.000Z";
    await send(["z", "m", "a"].map((e, i) => event(run, e, { timestamp: at, agent_id: `agent-${i}`, parent_event_id: i ? "z" : undefined })));
    const stored = (await getRunStore().getRun(run))!.traceEvents.filter((e) => e.timestamp === at);
    expect(stored.map((e) => e.event_id)).toEqual(["z", "m", "a"]);
    expect(stored.map((e) => e.agent_id)).toEqual(["agent-0", "agent-1", "agent-2"]);
    expect(stored[1]?.parent_event_id).toBe("z");
  });
};

describe("ingestion convergence (file)", suiteFor("file"));
describe.skipIf(!PG_URL)("ingestion convergence (postgres)", suiteFor("postgres"));
