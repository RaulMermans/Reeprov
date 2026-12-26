import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";
import { decodeOtlpJson } from "../otlp/json";
import { mapSpansToNormalization } from "../otlp/mapSpans";
import { langgraphAdapter } from "./langgraph";
import { openaiAgentsAdapter } from "./openaiAgents";
import type { IngestionContext, NormalizationResult, ValidationResult } from "../types";
import type { TraceEvent } from "@/lib/proof-layer/schemas";
import { traceEventSchema } from "@/lib/proof-layer/schemas";

function stepEventTypes(stepType: string, failed: boolean): { start: TraceEvent["event_type"]; end: TraceEvent["event_type"] } {
  if (stepType === "model_call") return { start: "model_call_started", end: "model_call_completed" };
  if (stepType === "tool_call") return { start: "tool_call_started", end: failed ? "tool_call_failed" : "tool_call_completed" };
  return { start: "node_started", end: failed ? "node_failed" : "node_completed" };
}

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
    // Losing records silently would present a partial run as a complete one.
    const dropped = body.events.length - events.length;
    const runId = body.run_id ?? events[0]?.run_id ?? `import_${context.projectId}`;
    return {
      adapterId: "artifact-import",
      adapterVersion: "1.0.0",
      sourceSchemaVersion: "reeprov-events-1",
      runId,
      workflowId: body.workflow_id ?? events[0]?.workflow_id ?? "imported",
      summary: "Imported Reeprov events",
      events,
      completeness: dropped > 0 ? "partial" : "complete",
      imported: true,
      warnings: dropped > 0 ? [`events_rejected:${dropped}`] : [],
      unsupportedFields: [],
      source: { spanIds: [] },
      provenance: { source_adapter: "artifact-import", imported: true, replay_from_telemetry: false },
    };
  }
  if (format === "reeprov_run_artifact") {
    const artifact = runArtifactSchema.parse(payload);
    const events: TraceEvent[] = [];
    // A step recorded from an event becomes that event again. Any other step
    // becomes a start and an end.
    const recorded = new Map(
      artifact.trajectory.flatMap((step) => {
        const type = traceEventSchema.shape.event_type.safeParse(step.metadata?.["original_event_type"]);
        return type.success ? [[step.step_id, type.data] as const] : [];
      }),
    );
    const parentEvent = (id?: string) => (!id || recorded.has(id) ? id : `${id}:start`);
    for (const [index, step] of artifact.trajectory.entries()) {
      const recordedType = recorded.get(step.step_id);
      if (recordedType) {
        events.push({
          event_id: step.step_id,
          run_id: artifact.identity.run_id,
          workflow_id: artifact.identity.workflow_id ?? "imported",
          node_id: step.node_id,
          agent_id: step.agent_id,
          parent_event_id: parentEvent(step.parent_step_id),
          timestamp: step.started_at,
          event_type: recordedType,
          status: step.status === "failed" || step.status === "degraded" ? step.status : "completed",
          duration_ms: step.duration_ms,
          input_summary: step.input_summary,
          output_summary: step.output_summary,
          metadata: { ...step.metadata, source_adapter: "artifact-import", imported: true },
        });
        continue;
      }
      const failed = step.status === "failed";
      const types = stepEventTypes(step.step_type, failed);
      const startId = step.step_id || `import-step-${index}`;
      events.push({
        event_id: `${startId}:start`,
        run_id: artifact.identity.run_id,
        workflow_id: artifact.identity.workflow_id ?? "imported",
        node_id: step.node_id ?? step.name,
        parent_event_id: parentEvent(step.parent_step_id),
        timestamp: step.started_at,
        event_type: types.start,
        status: "started",
        input_summary: step.input_summary,
        metadata: {
          source_adapter: "artifact-import",
          imported: true,
          observed: "trajectory",
          original_step_id: step.step_id,
          original_status: step.status,
          timestamp_provenance: step.started_at ? "source" : "unknown",
        },
      });
      events.push({
        event_id: `${startId}:end`,
        run_id: artifact.identity.run_id,
        workflow_id: artifact.identity.workflow_id ?? "imported",
        node_id: step.node_id ?? step.name,
        parent_event_id: `${startId}:start`,
        timestamp: step.completed_at ?? step.started_at,
        event_type: types.end,
        status: failed ? "failed" : step.status === "skipped" ? "skipped" : "completed",
        duration_ms: step.duration_ms,
        input_summary: step.input_summary,
        output_summary: step.output_summary,
        metadata: {
          source_adapter: "artifact-import",
          imported: true,
          observed: "trajectory",
          original_step_id: step.step_id,
          original_status: step.status,
          boundary_ids: step.boundary_ids,
          timestamp_provenance: (step.completed_at ?? step.started_at) ? "source" : "unknown",
        },
      });
    }
    const warnings = ["imported_artifact_is_not_live_instrumentation"];
    if (artifact.trajectory.length === 0) {
      warnings.push("limited_import_no_trajectory");
    }
    return {
      adapterId: "artifact-import",
      adapterVersion: "1.0.0",
      sourceSchemaVersion: artifact.schema_version,
      runId: `${artifact.identity.run_id}_imported`,
      workflowId: artifact.identity.workflow_id ?? "imported",
      summary: artifact.execution.summary || "Imported canonical artifact",
      events,
      failed: artifact.execution.status === "failed",
      completeness: artifact.execution.status === "completed" || artifact.execution.status === "failed"
        ? "complete"
        : "partial",
      imported: true,
      warnings,
      unsupportedFields: [],
      source: { traceId: artifact.identity.run_id, spanIds: artifact.trajectory.map((s) => s.step_id) },
      provenance: {
        source_adapter: "artifact-import",
        imported: true,
        original_run_id: artifact.identity.run_id,
        original_status: artifact.execution.status,
        original_identity: artifact.identity,
        trajectory_steps: artifact.trajectory.length,
        boundary_count: artifact.boundaries.length,
        replay_from_telemetry: false,
      },
    };
  }
  throw new Error("unsupported_schema");
}
