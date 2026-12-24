/**
 * OTLP/HTTP traces receiver.
 *
 * Standard exporter URL: {origin}/v1/traces (rewritten) or {origin}/api/v1/traces.
 * Supported: OTLP/HTTP JSON and protobuf, gzip/deflate.
 * Not supported: OTLP/gRPC, metrics, logs.
 * Also accepts a JSON `moody_blues.proxy_evidence.v1` bundle: docs/integrations/moody-blues-mcp-proxy.md
 *
 * Auth: x-reeprov-key or Authorization: Bearer <ingest key>
 * Project: scoped ingest key, else x-reeprov-project-id. Resource attributes are not trusted.
 */

import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse } from "@/lib/api/errors";
import { requireIngestAuth } from "@/lib/db/getStores";
import { INGEST_LIMITS } from "@/lib/ingest/limits";
import { decodeOtlpRequest, peekJsonBody } from "@/lib/ingest/otlp/decode";
import { mapSpansToBatch } from "@/lib/ingest/otlp/mapSpans";
import { persistNormalizedBatch } from "@/lib/ingest/persist";
import { isMoodyBluesPayload } from "@/lib/integrations/moody-blues/contract";
import { ingestProxyEvidence } from "@/lib/integrations/moody-blues/ingest";
import { ProjectStore } from "@/lib/projects/projectStore";

function projectFromRequest(
  request: Request,
  scopedProjectId: string | undefined,
): string | undefined {
  if (scopedProjectId) return scopedProjectId;
  return request.headers.get("x-reeprov-project-id")?.trim() || undefined;
}

export async function POST(request: Request) {
  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > INGEST_LIMITS.maxCompressedBytes) {
      return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    }

    const auth = await requireIngestAuth(request, "POST /v1/traces");
    const projectId = projectFromRequest(request, auth.integration?.projectId ?? auth.projectId);
    if (!projectId) {
      throw new ApiError(400, "missing_project", "Provide a project-scoped ingest key or x-reeprov-project-id.", true);
    }
    if (auth.integration && auth.integration.projectId !== projectId) {
      throw new ApiError(403, "forbidden_scope", "This ingest key is not authorized for the given project.", true);
    }

    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > INGEST_LIMITS.maxCompressedBytes) {
      return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    }

    const json = peekJsonBody({
      body,
      contentType: request.headers.get("content-type"),
      contentEncoding: request.headers.get("content-encoding"),
    });
    if (isMoodyBluesPayload(json)) {
      const owner = await ProjectStore.getProject(projectId);
      const { status, receipt } = await ingestProxyEvidence(json, projectId, owner?.name ?? projectId);
      return NextResponse.json(receipt, { status });
    }

    let decoded;
    try {
      decoded = decodeOtlpRequest({
        body,
        contentType: request.headers.get("content-type"),
        contentEncoding: request.headers.get("content-encoding"),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "malformed_otlp";
      if (message.includes("too_large") || message === "payload_too_large" || message === "uncompressed_payload_too_large") {
        return NextResponse.json({ error: message }, { status: 413 });
      }
      return NextResponse.json({ error: message }, { status: 400 });
    }

    const completeHint = request.headers.get("x-reeprov-complete") === "1"
      || request.headers.get("x-reeprov-complete") === "true";
    const project = await ProjectStore.getProject(projectId);
    const projectName = project?.name ?? projectId;
    const batch = mapSpansToBatch(decoded.batch.spans, {
      projectId,
      projectName,
      completeHint,
    });
    const outcomes = await persistNormalizedBatch(batch.traces, projectId, projectName);
    const rejectedSpans = outcomes.reduce((n, o) => n + o.rejected + o.conflicts.length, 0)
      + batch.rejectedGroups.length;
    const response = {
      executions: outcomes.map((o) => ({ runId: o.runId, completeness: o.completeness })),
      ...(rejectedSpans > 0
        ? { partialSuccess: { rejectedSpans, errorMessage: outcomes.flatMap((o) => o.conflicts)[0]?.reason ?? "partial_rejection" } }
        : {}),
    };
    return NextResponse.json(response, { status: 200 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
