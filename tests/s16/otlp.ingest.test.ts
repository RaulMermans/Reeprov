import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as otlpExport } from "@/app/api/v1/traces/route";
import { fileRunStore } from "@/lib/runs/runStore";
import { fileIntegrationStore } from "@/lib/integrations/integrationStore";
import { encodeOtlpProtobuf } from "@/lib/ingest/otlp/protobuf";
import { decodeOtlpJson } from "@/lib/ingest/otlp/json";
import { decodeOtlpProtobuf } from "@/lib/ingest/otlp/protobuf";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { computeCaptureReadiness } from "@/lib/projects/captureReadiness";
import { capabilitiesFromReadiness } from "@/lib/studio/capabilityProfile";
import type { DecodedSpan } from "@/lib/ingest/otlp/json";
import { otlpRunId } from "@/lib/ingest/identity";
import { mapSpansToNormalization } from "@/lib/ingest/otlp/mapSpans";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s16-otlp-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "shared-ingest";
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_INGEST_KEY"] = originalIngest;
  process.env["AGENTPULSE_ACCESS_KEY"] = originalAccess;
  await rm(tmpDir, { recursive: true, force: true });
});

const TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ROOT = "bbbbbbbbbbbbbbbb";
const CHILD = "cccccccccccccccc";

function span(partial: Partial<DecodedSpan> & Pick<DecodedSpan, "spanId" | "name">): DecodedSpan {
  return {
    traceId: TRACE,
    parentSpanId: undefined,
    kind: 1,
    startTimeUnixNano: "1700000000000000000",
    endTimeUnixNano: "1700000001000000000",
    attributes: {},
    resource: { "service.name": "otlp-agent" },
    scope: { name: "test", version: "1" },
    events: [],
    links: [],
    ...partial,
  };
}

function jsonPayload(spans: DecodedSpan[]) {
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "otlp-agent" } }] },
      scopeSpans: [{
        scope: { name: "test", version: "1" },
        spans: spans.map((s) => ({
          traceId: s.traceId,
          spanId: s.spanId,
          parentSpanId: s.parentSpanId,
          name: s.name,
          kind: s.kind,
          startTimeUnixNano: s.startTimeUnixNano,
          endTimeUnixNano: s.endTimeUnixNano,
          attributes: Object.entries(s.attributes).map(([key, value]) => ({
            key,
            value: typeof value === "string" ? { stringValue: value } : typeof value === "boolean" ? { boolValue: value } : { intValue: String(value) },
          })),
          status: s.status,
        })),
      }],
    }],
  };
}

function req(body: unknown, extra: HeadersInit = {}, encoding: "json" | "protobuf" | "gzip-json" = "json") {
  const headers = new Headers({ "x-reeprov-key": "shared-ingest", "x-reeprov-project-id": "otlp-proj", ...extra });
  let payload: BodyInit;
  if (encoding === "protobuf") {
    headers.set("content-type", "application/x-protobuf");
    payload = Buffer.from(body as Uint8Array);
  } else if (encoding === "gzip-json") {
    headers.set("content-type", "application/json");
    headers.set("content-encoding", "gzip");
    payload = gzipSync(Buffer.from(JSON.stringify(body)));
  } else {
    headers.set("content-type", "application/json");
    payload = JSON.stringify(body);
  }
  return new Request("http://localhost/v1/traces", { method: "POST", headers, body: payload });
}

describe("OTLP/HTTP receiver", () => {
  it("decodes JSON and protobuf identically", () => {
    const spans = [span({ spanId: ROOT, name: "root" })];
    const json = decodeOtlpJson(jsonPayload(spans));
    const proto = decodeOtlpProtobuf(encodeOtlpProtobuf(spans));
    expect(proto.spans[0]?.traceId).toBe(json.spans[0]?.traceId);
    expect(proto.spans[0]?.spanId).toBe(json.spans[0]?.spanId);
    expect(proto.spans[0]?.name).toBe("root");
  });

  it("persists a parent-child GenAI trace without claiming replay", async () => {
    const payload = jsonPayload([
      span({
        spanId: ROOT,
        name: "invoke_agent",
        attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "support" },
      }),
      span({
        spanId: CHILD,
        parentSpanId: ROOT,
        name: "chat",
        kind: 3,
        attributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.request.model": "mock-model",
          "gen_ai.usage.input_tokens": 12,
          "gen_ai.usage.output_tokens": 4,
        },
      }),
    ]);
    const res = await otlpExport(req(payload));
    expect(res.status).toBe(200);
    const runId = otlpRunId("otlp-proj", TRACE);
    const stored = await fileRunStore.getRun(runId);
    expect(stored?.runRecord.project_id).toBe("otlp-proj");
    expect(stored?.traceEvents.some((e) => e.metadata?.["source_parent_span_id"] === ROOT)).toBe(true);
    expect(stored?.traceEvents.some((e) => e.event_type === "model_call_completed")).toBe(true);
    const artifact = await getCanonicalRun(runId);
    expect(artifact?.provenance.metadata?.["source_trace_id"]).toBe(TRACE);
    expect(artifact?.provenance.metadata?.["execution_completeness"]).toBe("partial");
    const caps = capabilitiesFromReadiness(await computeCaptureReadiness(artifact));
    expect(caps.find((c) => c.id === "replay")?.state).not.toBe("verified");
    expect(caps.find((c) => c.id === "replay")?.state).not.toBe("available");
  });

  it("accepts gzip JSON and protobuf encodings", async () => {
    const spans = [span({ spanId: ROOT, name: "root" })];
    expect((await otlpExport(req(jsonPayload(spans), {}, "gzip-json"))).status).toBe(200);
    expect((await otlpExport(req(encodeOtlpProtobuf(spans), {}, "protobuf"))).status).toBe(200);
  });

  it("handles out-of-order child-before-parent and duplicate spans", async () => {
    const childFirst = jsonPayload([
      span({ spanId: CHILD, parentSpanId: ROOT, name: "child" }),
    ]);
    const parentLater = jsonPayload([
      span({ spanId: ROOT, name: "parent" }),
      span({ spanId: CHILD, parentSpanId: ROOT, name: "child" }),
    ]);
    expect((await otlpExport(req(childFirst))).status).toBe(200);
    expect((await otlpExport(req(parentLater))).status).toBe(200);
    const stored = await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE));
    const childStarts = stored?.traceEvents.filter((e) => e.event_id.includes(`${CHILD}:start`)) ?? [];
    expect(childStarts).toHaveLength(1);
  });

  it("records conflicting duplicates without overwrite", async () => {
    const first = jsonPayload([span({ spanId: ROOT, name: "alpha", startTimeUnixNano: "1700000000000000000" })]);
    const conflict = jsonPayload([span({ spanId: ROOT, name: "beta", startTimeUnixNano: "1800000000000000000" })]);
    await otlpExport(req(first));
    await otlpExport(req(conflict));
    const stored = await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE));
    expect(stored?.traceEvents.find((e) => e.event_id.includes(":start"))?.metadata).toBeTruthy();
    const artifact = await getCanonicalRun(otlpRunId("otlp-proj", TRACE));
    const conflicts = artifact?.provenance.metadata?.["conflicts"] as Array<{ reason: string }>;
    expect(conflicts?.some((c) => c.reason === "conflicting_duplicate")).toBe(true);
    expect(stored?.traceEvents.find((e) => e.node_id === ROOT && e.event_type === "node_started")).toBeTruthy();
  });

  it("rejects spoofed project attributes and foreign scoped keys", async () => {
    const integ = await fileIntegrationStore.createIntegration({ projectId: "project-a", projectName: "A" });
    const { rawKey } = (await fileIntegrationStore.generateIngestKey(integ.integrationId))!;
    const payload = jsonPayload([
      span({
        spanId: ROOT,
        name: "root",
        resource: { "service.name": "x", "reeprov.project_id": "project-b" },
        attributes: { "reeprov.project_id": "project-b" },
      }),
    ]);
    const send = (project: string) => otlpExport(req(payload, { "x-reeprov-key": rawKey, "x-reeprov-project-id": project }));
    expect((await send("project-b")).status).toBe(403);
    expect((await send("project-a")).status).toBe(200);
    expect(await fileRunStore.getRun(otlpRunId("project-b", TRACE))).toBeNull();
    expect(await fileRunStore.getRun(otlpRunId("project-a", TRACE))).not.toBeNull();
  });

  it("rejects revoked keys and oversized payloads", async () => {
    const integ = await fileIntegrationStore.createIntegration({ projectId: "revoked-proj", projectName: "R" });
    const generated = await fileIntegrationStore.generateIngestKey(integ.integrationId);
    await fileIntegrationStore.revokeIngestKey(integ.integrationId);
    const res = await otlpExport(req(jsonPayload([span({ spanId: ROOT, name: "root" })]), {
      "x-reeprov-key": generated!.rawKey,
      "x-reeprov-project-id": "revoked-proj",
    }));
    expect(res.status).toBeGreaterThanOrEqual(400);

    const huge = new Request("http://localhost/v1/traces", {
      method: "POST",
      headers: { "x-reeprov-key": "shared-ingest", "content-length": String(9 * 1024 * 1024) },
      body: "{}",
    });
    expect((await otlpExport(huge)).status).toBe(413);
  });

  it("records decode+normalize time for 10/100/1000 spans", () => {
    const sizes = [10, 100, 1000];
    const timings: Record<number, number> = {};
    for (const size of sizes) {
      const many = Array.from({ length: size }, (_, i) => span({
        spanId: (i + 1).toString(16).padStart(16, "0"),
        name: `span-${i}`,
      }));
      const started = performance.now();
      mapSpansToNormalization(many, { projectId: "bench" });
      timings[size] = performance.now() - started;
    }
    expect(timings[10]).toBeLessThan(200);
    expect(timings[100]).toBeLessThan(500);
    expect(timings[1000]).toBeLessThan(2000);
  });

  it("does not fabricate missing model output", async () => {
    await otlpExport(req(jsonPayload([
      span({ spanId: ROOT, name: "chat", attributes: { "gen_ai.operation.name": "chat" } }),
    ])));
    const stored = await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE));
    const completed = stored?.traceEvents.find((e) => e.event_type === "model_call_completed");
    expect(completed?.output_summary).toBeUndefined();
  });
});
