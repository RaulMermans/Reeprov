import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as otlpExport } from "@/app/api/v1/traces/route";
import { fileRunStore } from "@/lib/runs/runStore";
import { fileIntegrationStore } from "@/lib/integrations/integrationStore";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { decodeOtlpRequest } from "@/lib/ingest/otlp/decode";
import { mapSpansToBatch, sourceTimestamp } from "@/lib/ingest/otlp/mapSpans";
import { otlpRunId } from "@/lib/ingest/identity";
import { INGEST_LIMITS } from "@/lib/ingest/limits";
import type { DecodedSpan } from "@/lib/ingest/otlp/json";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s16-integrity-"));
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

const TRACE_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TRACE_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SPAN_A = "1111111111111111";
const SPAN_B = "2222222222222222";
const CHILD = "3333333333333333";

function span(partial: Partial<DecodedSpan> & Pick<DecodedSpan, "spanId" | "name" | "traceId">): DecodedSpan {
  return {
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

function jsonPayload(spans: DecodedSpan[], resources?: Array<{ service: string; spans: DecodedSpan[] }>) {
  if (resources) {
    return {
      resourceSpans: resources.map((r) => ({
        resource: { attributes: [{ key: "service.name", value: { stringValue: r.service } }] },
        scopeSpans: [{
          scope: { name: "test", version: "1" },
          spans: r.spans.map(encodeSpan),
        }],
      })),
    };
  }
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "otlp-agent" } }] },
      scopeSpans: [{ scope: { name: "test", version: "1" }, spans: spans.map(encodeSpan) }],
    }],
  };
}

function encodeSpan(s: DecodedSpan) {
  return {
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
  };
}

function req(body: unknown, extra: HeadersInit = {}, encoding: "json" | "gzip-json" = "json") {
  const headers = new Headers({ "x-reeprov-key": "shared-ingest", "x-reeprov-project-id": "otlp-proj", ...extra });
  let payload: BodyInit;
  if (encoding === "gzip-json") {
    headers.set("content-type", "application/json");
    headers.set("content-encoding", "gzip");
    payload = gzipSync(Buffer.from(JSON.stringify(body)));
  } else {
    headers.set("content-type", "application/json");
    payload = JSON.stringify(body);
  }
  return new Request("http://localhost/v1/traces", { method: "POST", headers, body: payload });
}

describe("OTLP multi-trace and integrity", () => {
  it("persists two independent traces from one request", async () => {
    const payload = jsonPayload([
      span({ traceId: TRACE_A, spanId: SPAN_A, name: "a" }),
      span({ traceId: TRACE_B, spanId: SPAN_B, name: "b" }),
    ]);
    expect((await otlpExport(req(payload))).status).toBe(200);
    expect(await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE_A))).not.toBeNull();
    expect(await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE_B))).not.toBeNull();
  });

  it("keeps resource-distinct traces isolated", async () => {
    const payload = jsonPayload([], [
      { service: "svc-a", spans: [span({ traceId: TRACE_A, spanId: SPAN_A, name: "a", resource: { "service.name": "svc-a" } })] },
      { service: "svc-b", spans: [span({ traceId: TRACE_B, spanId: SPAN_B, name: "b", resource: { "service.name": "svc-b" } })] },
    ]);
    await otlpExport(req(payload));
    const a = await getCanonicalRun(otlpRunId("otlp-proj", TRACE_A));
    const b = await getCanonicalRun(otlpRunId("otlp-proj", TRACE_B));
    expect(a?.provenance.metadata?.["service_name"]).toBe("svc-a");
    expect(b?.provenance.metadata?.["service_name"]).toBe("svc-b");
  });

  it("joins parent and child spans across batches", async () => {
    await otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: CHILD, parentSpanId: SPAN_A, name: "child" })])));
    await otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: SPAN_A, name: "parent" })])));
    const stored = await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE_A));
    expect(stored?.traceEvents.some((e) => e.metadata?.["source_parent_span_id"] === SPAN_A)).toBe(true);
    expect(stored?.traceEvents.some((e) => e.node_id === SPAN_A)).toBe(true);
  });

  it("does not complete from a single batch without a completion hint", async () => {
    await otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: SPAN_A, name: "root" })])));
    const artifact = await getCanonicalRun(otlpRunId("otlp-proj", TRACE_A));
    expect(artifact?.provenance.metadata?.["execution_completeness"]).toBe("partial");
  });

  it("promotes to complete then keeps complete when a late span arrives", async () => {
    await otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: SPAN_A, name: "root" })]), { "x-reeprov-complete": "1" }));
    let artifact = await getCanonicalRun(otlpRunId("otlp-proj", TRACE_A));
    expect(artifact?.provenance.metadata?.["execution_completeness"]).toBe("complete");
    await otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: SPAN_B, name: "late" })])));
    artifact = await getCanonicalRun(otlpRunId("otlp-proj", TRACE_A));
    expect(artifact?.provenance.metadata?.["execution_completeness"]).toBe("complete");
    expect(artifact?.execution.status).not.toBe("running");
    expect((artifact?.provenance.metadata?.["normalization_warnings"] as string[]).some((w) => w.includes("late_arriving"))).toBe(true);
  });

  it("does not fabricate observed timestamps", () => {
    expect(sourceTimestamp(undefined).provenance).toBe("unknown");
    expect(sourceTimestamp("not-a-number").provenance).toBe("invalid");
    expect(sourceTimestamp("1700000000000000000").provenance).toBe("source");
    const mapped = mapSpansToBatch([span({
      traceId: TRACE_A,
      spanId: SPAN_A,
      name: "no-time",
      startTimeUnixNano: undefined,
      endTimeUnixNano: undefined,
    })], { projectId: "otlp-proj" });
    expect(mapped.traces[0]?.events[0]?.metadata?.["timestamp_provenance"]).toBe("unknown");
    expect(mapped.traces[0]?.events[0]?.timestamp).toBe("");
    expect(mapped.traces[0]?.events[0]?.duration_ms).toBeUndefined();
  });

  it("rejects mixed invalid groups without merging traces", () => {
    const batch = mapSpansToBatch([
      span({ traceId: TRACE_A, spanId: SPAN_A, name: "ok" }),
      { ...span({ traceId: "bad", spanId: "x", name: "bad" }), traceId: "zz", spanId: "yy" },
    ], { projectId: "p" });
    expect(batch.traces).toHaveLength(1);
    expect(batch.rejectedGroups.length).toBeGreaterThan(0);
  });

  it("isolates project identity across scoped keys", async () => {
    const integ = await fileIntegrationStore.createIntegration({ projectId: "project-a", projectName: "A" });
    const { rawKey } = (await fileIntegrationStore.generateIngestKey(integ.integrationId))!;
    const send = (project: string) => otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: SPAN_A, name: "root" })]), {
      "x-reeprov-key": rawKey,
      "x-reeprov-project-id": project,
    }));
    expect((await send("project-b")).status).toBe(403);
    expect(await fileRunStore.getRun(otlpRunId("project-a", TRACE_A))).toBeNull();
    await send("project-a");
    expect(await fileRunStore.getRun(otlpRunId("project-b", TRACE_A))).toBeNull();
    expect(await fileRunStore.getRun(otlpRunId("project-a", TRACE_A))).not.toBeNull();
  });

  it("enforces decompression bounds during inflate", () => {
    const huge = Buffer.alloc(INGEST_LIMITS.maxUncompressedBytes + 1024, 1);
    const compressed = gzipSync(huge);
    expect(() => decodeOtlpRequest({
      body: compressed,
      contentType: "application/json",
      contentEncoding: "gzip",
    })).toThrow(/uncompressed_payload_too_large|malformed/);
  });

  it("rejects malformed gzip without mutating storage", async () => {
    const headers = new Headers({
      "x-reeprov-key": "shared-ingest",
      "x-reeprov-project-id": "otlp-proj",
      "content-type": "application/json",
      "content-encoding": "gzip",
    });
    const res = await otlpExport(new Request("http://localhost/v1/traces", {
      method: "POST",
      headers,
      body: Buffer.from("not-gzip"),
    }));
    expect(res.status).toBe(400);
    expect(await fileRunStore.getRun(otlpRunId("otlp-proj", TRACE_A))).toBeNull();
  });

  it("rejects unsupported content-encoding", async () => {
    const res = await otlpExport(req(jsonPayload([span({ traceId: TRACE_A, spanId: SPAN_A, name: "a" })]), {
      "content-encoding": "br",
    }));
    expect(res.status).toBe(400);
  });
});
