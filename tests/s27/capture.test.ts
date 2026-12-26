/** What was lost or overstated between a client and the canonical run. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as start } from "@/app/api/runs/start/route";
import { POST as complete } from "@/app/api/runs/complete/route";
import { POST as events } from "@/app/api/traces/events/route";
import { POST as boundaries } from "@/app/api/traces/boundaries/route";
import { POST as importRun } from "@/app/api/ingest/import/route";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { INGEST_LIMITS } from "@/lib/ingest/limits";
import { mapSpansToBatch } from "@/lib/ingest/otlp/mapSpans";
import { decodeOtlpJson } from "@/lib/ingest/otlp/json";
import { fileIntegrationStore } from "@/lib/integrations/integrationStore";
import { INGEST_KEY, post, useTempStore } from "../s26/helpers";

let cleanup: () => Promise<void>;
beforeEach(async () => { ({ cleanup } = await useTempStore()); });
afterEach(() => cleanup());

const event = (id: string, fields: Record<string, unknown>) => ({
  event_id: id, run_id: "r", workflow_id: "w", timestamp: `2026-01-01T00:00:0${id.length}.000Z`, status: "completed", ...fields,
});
async function capture(list: unknown[]) {
  await start(post("/api/runs/start", { run_id: "r", project_id: "p", project_name: "p", workflow_id: "w", summary: "s" }, INGEST_KEY));
  expect((await events(post("/api/traces/events", { events: list }, INGEST_KEY))).status).toBe(200);
  await complete(post("/api/runs/complete", { run_id: "r" }, INGEST_KEY));
  return (await getCanonicalRun("r"))!;
}

describe("canonical run", () => {
  it("counts a model call once when its start and its end both arrive", async () => {
    const run = await capture([
      event("a", { event_type: "model_call_started", metadata: { model: "m" } }),
      event("bb", { event_type: "model_call_completed", parent_event_id: "a", metadata: { model: "m" } }),
    ]);
    expect(run.models).toHaveLength(1);
  });

  it("keeps the error of a failed tool call and every tool call", async () => {
    const run = await capture([
      event("a", { event_type: "tool_call_completed", metadata: { tool_name: "ok" } }),
      event("bb", { event_type: "tool_call_completed", status: "failed", error_message: "pager unavailable", metadata: { tool_name: "bad" } }),
      event("ccc", { event_type: "tool_call_failed", status: "failed", metadata: { tool_name: "worse" } }),
    ]);
    expect(run.tools.map((t) => [t.tool_name, t.status])).toEqual([["ok", "completed"], ["bad", "failed"], ["worse", "failed"]]);
    expect(run.tools[1]!.error).toBe("pager unavailable");
  });

  it("keeps every handoff", async () => {
    const handoff = (id: string, from: string, to: string) =>
      event(id, { event_type: "agent_handoff", agent_id: from, metadata: { from_agent_id: from, to_agent_id: to } });
    const run = await capture([handoff("a", "one", "two"), handoff("bb", "two", "three")]);
    expect(run.handoffs.map((h) => [h.from_agent_id, h.to_agent_id])).toEqual([["one", "two"], ["two", "three"]]);
  });

  it("accepts a boundary whose unset fields are null, and keeps a null output", async () => {
    await start(post("/api/runs/start", { run_id: "r", project_id: "p", project_name: "p", workflow_id: "w", summary: "s" }, INGEST_KEY));
    const res = await boundaries(post("/api/traces/boundaries", { boundaries: [{
      runId: "r", boundaryType: "tool_call", name: "t", input: { a: 1 }, output: null, error: null, durationMs: null, nodeId: null, metadata: null,
    }] }, INGEST_KEY));
    expect(res.status).toBe(200);
    expect((await getCanonicalRun("r"))!.boundaries[0]!.output?.captured).toBe(true);
  });
});

describe("import", () => {
  const send = (body: unknown) => importRun(post("/api/ingest/import", body, INGEST_KEY, { "x-reeprov-project-id": "p" }));

  it("restores a run exported by this server: same calls, same outcome, nothing replayable", async () => {
    const source = await capture([
      event("a", { event_type: "tool_call_completed", metadata: { tool_name: "lookup" } }),
      event("bb", { event_type: "model_call_completed", metadata: { model: "m" } }),
    ]);
    const { run_id } = await (await send(source)).json() as { run_id: string };
    const copy = (await getCanonicalRun(run_id))!;
    expect(copy.trajectory.map((s) => s.name)).toEqual(source.trajectory.map((s) => s.name));
    expect([copy.tools.map((t) => t.tool_name), copy.models.map((m) => m.model_name)]).toEqual([["lookup"], ["m"]]);
    expect(copy.boundaries).toEqual([]);
  });

  it("stores a failed execution as failed", async () => {
    await send({ adapter: "langgraph", run_id: "lg", error: "boom", nodes: [{ id: "n", name: "n", started_at: "2026-01-01T00:00:00Z" }] });
    expect((await getCanonicalRun("lg"))!.execution.status).toBe("failed");
  });

  it("measures its size limit in bytes", async () => {
    const pad = "é".repeat(INGEST_LIMITS.maxImportBytes / 2);
    expect((await send({ run_id: "big", events: [], pad })).status).toBe(413);
  });
});

it("reports the spans of an OTLP request that it does not store", () => {
  const spans = Array.from({ length: INGEST_LIMITS.maxSpansPerRequest + 2 }, (_, n) => ({
    traceId: "ab".repeat(16), spanId: (n + 1).toString(16).padStart(16, "0"), name: "s", startTimeUnixNano: "1", endTimeUnixNano: "2",
  }));
  const decoded = decodeOtlpJson({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ spans }] }] });
  expect(mapSpansToBatch(decoded.spans, { projectId: "p", projectName: "p" }).rejectedGroups.map((g) => g.reason)).toEqual(["too_many_spans", "too_many_spans"]);
});

it("answers malformed JSON with 400, which clients do not retry", async () => {
  const request = () => new Request("http://localhost/x", { method: "POST", body: "{", headers: { "x-reeprov-key": INGEST_KEY } });
  for (const route of [start, complete, events, boundaries]) expect((await route(request())).status).toBe(400);
});

it("does not lose a key revocation to runs that arrive at the same time", async () => {
  const { integrationId } = await fileIntegrationStore.createIntegration({ projectId: "p", projectName: "p" });
  await fileIntegrationStore.generateIngestKey(integrationId);
  await Promise.all([
    ...Array.from({ length: 10 }, (_, n) => fileIntegrationStore.recordEventSeen("p", { runId: `r${n}` })),
    fileIntegrationStore.revokeIngestKey(integrationId),
    ...Array.from({ length: 10 }, (_, n) => fileIntegrationStore.recordEventSeen("p", { runId: `s${n}` })),
  ]);
  const after = (await fileIntegrationStore.getIntegration(integrationId))!;
  expect(after.ingestKeyHash).toBeUndefined();
  expect(after.runCount).toBe(20);
});
