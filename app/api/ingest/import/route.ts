/**
 * Offline execution artifact import. Never executes imported content.
 * Auth: ingest key. Public demo must not expose this route.
 */

import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { requireIngestAuth, getRunStore } from "@/lib/db/getStores";
import { ProjectStore } from "@/lib/projects/projectStore";
import { INGEST_LIMITS } from "@/lib/ingest/limits";
import { detectArtifactFormat, normalizeArtifact, validateArtifact } from "@/lib/ingest/adapters/artifact";
import { persistNormalizedResult } from "@/lib/ingest/persist";
import { isMoodyBluesPayload } from "@/lib/integrations/moody-blues/contract";
import { ingestProxyEvidence } from "@/lib/integrations/moody-blues/ingest";

export async function POST(request: Request) {
  try {
    const auth = await requireIngestAuth(request, "POST /api/ingest/import");
    const projectId = auth.integration?.projectId ?? auth.projectId ?? request.headers.get("x-reeprov-project-id")?.trim();
    if (!projectId) {
      throw new ApiError(400, "missing_project", "Project-scoped ingest key or x-reeprov-project-id is required.", true);
    }
    if (auth.integration && auth.integration.projectId !== projectId) {
      throw new ApiError(403, "forbidden_scope", "This ingest key is not authorized for the given project.", true);
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      throw invalidRequest("Import accepts application/json only. Archives and executables are rejected.");
    }
    const raw = await request.text();
    if (raw.length > INGEST_LIMITS.maxImportBytes) {
      return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      throw invalidRequest("Malformed JSON.");
    }

    if (isMoodyBluesPayload(payload)) {
      const owner = await ProjectStore.getProject(projectId);
      const { status, receipt } = await ingestProxyEvidence(payload, projectId, owner?.name ?? projectId);
      return NextResponse.json(receipt, { status });
    }

    const format = detectArtifactFormat(payload);
    const validation = validateArtifact(payload);
    if (!validation.ok || format === "unknown") {
      throw invalidRequest(`Unsupported or invalid artifact: ${validation.errors.join("; ") || format}`);
    }

    const project = await ProjectStore.getProject(projectId);
    const normalized = normalizeArtifact(payload, {
      projectId,
      projectName: project?.name ?? projectId,
      imported: true,
    });
    const existing = await getRunStore().getRun(normalized.runId);
    if (existing && existing.runRecord.project_id === projectId) {
      return NextResponse.json({
        ok: false,
        code: "duplicate_import",
        message: "An execution with this identity already exists. Import refuses silent overwrite.",
        run_id: normalized.runId,
      }, { status: 409 });
    }

    const outcome = await persistNormalizedResult(normalized, projectId, project?.name ?? projectId);
    return NextResponse.json({
      ok: true,
      format,
      imported: true,
      run_id: outcome.runId,
      accepted: outcome.accepted,
      duplicates: outcome.duplicates,
      rejected: outcome.rejected,
      conflicts: outcome.conflicts,
      warnings: normalized.warnings,
      unsupported_fields: normalized.unsupportedFields,
      completeness: outcome.completeness,
    }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
