import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";
import { decodeOtlpJson } from "../otlp/json";
import { mapSpansToNormalization } from "../otlp/mapSpans";
import { langgraphAdapter } from "./langgraph";
import { openaiAgentsAdapter } from "./openaiAgents";
import type { IngestionContext, NormalizationResult, ValidationResult } from "../types";
import type { TraceEvent } from "@/lib/proof-layer/schemas";
import { traceEventSchema } from "@/lib/proof-layer/schemas";

export function detectArtifactFormat(payload: unknown): string {
  const body = payload as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return "unknown";
  if (body["resourceSpans"] || body["resource_spans"]) return "otlp_json";
  if (body["schema_version"] && body["identity"] && body["execution"]) return "reeprov_run_artifact";
  if (body["adapter"] === "langgraph" || Array.isArray(body["nodes"])) return "langgraph";
  if (body["adapter"] === "openai-agents" || Array.isArray(body["spans"])) return "openai-agents";
  if (Array.isArray(body["events"])) return "reeprov_events";
  return "unknown";
}

export function validateArtifact(payload: unknown): ValidationResult {
  const format = detectArtifactFormat(payload);
  if (format === "unknown") return { ok: false, errors: ["unsupported_schema"] };
  if (format === "reeprov_run_artifact") {
    const parsed = runArtifactSchema.safeParse(payload);
    return parsed.success ? { ok: true, errors: [] } : { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  }
  return { ok: true, errors: [] };
}

export function normalizeArtifact(payload: unknown, context: IngestionContext): NormalizationResult {
  const format = detectArtifactFormat(payload);
  const importedContext = { ...context, imported: true };
  if (format === "otlp_json") {
    return mapSpansToNormalization(decodeOtlpJson(payload).spans, importedContext);
  }
  if (format === "langgraph") return langgraphAdapter.normalize(payload, importedContext);
  if (format === "openai-agents") return openaiAgentsAdapter.normalize(payload, importedContext);
  if (format === "reeprov_events") {
    const body = payload as { run_id?: string; workflow_id?: string; events: unknown[] };
    const events: TraceEvent[] = [];
    for (const raw of body.events) {
      const parsed = traceEventSchema.safeParse(raw);
      if (parsed.success) events.push(parsed.data);
    }
    const runId = body.run_id ?? events[0]?.run_id ?? `import_${context.projectId}`;
    return {
      adapterId: "artifact-import",
      adapterVersion: "1.0.0",
      sourceSchemaVersion: "reeprov-events-1",
      runId,
      workflowId: body.workflow_id ?? events[0]?.workflow_id ?? "imported",
      summary: "Imported Reeprov events",
      events,
      completeness: "complete",
      imported: true,
      warnings: [],
      unsupportedFields: [],
      source: { spanIds: [] },
      provenance: { source_adapter: "artifact-import", imported: true, replay_from_telemetry: false },
    };
  }
  if (format === "reeprov_run_artifact") {
    const artifact = runArtifactSchema.parse(payload);
    const events: TraceEvent[] = artifact.trajectory.map((step, index) => ({
      event_id: step.step_id || `import-step-${index}`,
      run_id: artifact.identity.run_id,
      workflow_id: artifact.identity.workflow_id ?? "imported",
      node_id: step.name,
      timestamp: step.started_at ?? artifact.execution.started_at,
      event_type: step.step_type === "model_call" ? "model_call_completed"
        : step.step_type === "tool_call" ? "tool_call_completed"
        : "node_completed",
      status: "completed",
      metadata: { source_adapter: "artifact-import", imported: true, observed: "trajectory" },
    }));
    return {
      adapterId: "artifact-import",
      adapterVersion: "1.0.0",
      sourceSchemaVersion: artifact.schema_version,
      runId: `${artifact.identity.run_id}_imported`,
      workflowId: artifact.identity.workflow_id ?? "imported",
      summary: artifact.execution.summary || "Imported canonical artifact",
      events,
      completeness: artifact.execution.status === "completed" ? "complete" : "partial",
      imported: true,
      warnings: ["imported_artifact_is_not_live_instrumentation"],
      unsupportedFields: [],
      source: { traceId: artifact.identity.run_id, spanIds: [] },
      provenance: {
        source_adapter: "artifact-import",
        imported: true,
        original_run_id: artifact.identity.run_id,
        replay_from_telemetry: false,
      },
    };
  }
  throw new Error("unsupported_schema");
}
