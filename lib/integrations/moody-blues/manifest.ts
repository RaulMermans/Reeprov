/**
 * Drafts a Moody Blues `WorkflowManifest` from the tools an integration was seen to use.
 *
 * It says only what an MCP server stated about its own tools, by the rules of Moody Blues' own
 * `proxy-init` (its ADR 0020). A tool name proves nothing. Nothing is ever confirmed here: only
 * the owner can do that, and Moody Blues refuses to compile a plan from an unconfirmed draft.
 */

import type { ProjectIntegration } from "@/lib/integrations/integrationTypes";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import type { SavedRun } from "@/lib/runs/runTypes";
import { MOODY_BLUES_SOURCE, type ToolRisk } from "./contract";

export interface ManifestTool {
  name: string;
  description: string | null;
  risk_class: ToolRisk;
  confirmed: false;
  annotations: Record<string, unknown> | null;
  output_schema: Record<string, unknown> | null;
  injection_target_fields: string[];
  verify_with_tool: null;
}

export interface WorkflowManifestDraft {
  schema_version: 1;
  target: string;
  tools: ManifestTool[];
}

/** Missing or contradictory hints are `unknown`. Mirrors `risk_from_annotations` upstream. */
export function riskFromAnnotations(annotations: Record<string, unknown> | null | undefined): ToolRisk {
  const reads = annotations?.["readOnlyHint"];
  const destroys = annotations?.["destructiveHint"];
  const repeatable = annotations?.["idempotentHint"];
  if (reads === true) return destroys === true ? "unknown" : "read_only";
  if (destroys === true) return "non_idempotent_write";
  if (reads === false && typeof repeatable === "boolean") {
    return repeatable ? "idempotent_write" : "non_idempotent_write";
  }
  return "unknown";
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parsedSchema(value: unknown): Record<string, unknown> | null {
  try {
    return typeof value === "string" ? record(JSON.parse(value)) : null;
  } catch {
    return null;
  }
}

/** `runs` must be newest first: the latest listing of a tool describes it. */
export async function buildManifestDraft(
  integration: Pick<ProjectIntegration, "integrationId">,
  runs: SavedRun[],
): Promise<WorkflowManifestDraft> {
  const tools = new Map<string, ManifestTool>();
  const targets = new Set<string>();
  const listedNames = new Set<string>(); // the others were only seen being called
  const add = (name: unknown, listed?: Record<string, unknown>) => {
    if (typeof name !== "string" || !name) return;
    const annotations = record(listed?.["annotations"]);
    const risk = riskFromAnnotations(annotations);
    const known = tools.get(name);
    if (known && (!listed || listedNames.has(name))) {
      // Two listings that disagree state nothing outright.
      if (annotations && known.risk_class !== risk) known.risk_class = "unknown";
      return;
    }
    if (listed) listedNames.add(name);
    tools.set(name, {
      name,
      description: typeof listed?.["description"] === "string" ? listed["description"] : null,
      risk_class: risk,
      confirmed: false,
      annotations,
      output_schema: parsedSchema(listed?.["output_schema_json"]),
      injection_target_fields: [],
      verify_with_tool: null,
    });
  };

  for (const run of runs) {
    const canaries = new Set(run.traceEvents.map((event) => event.metadata?.["injected_canary_tool"]));
    if (run.traceEvents.some((event) => event.metadata?.["source_adapter"] === MOODY_BLUES_SOURCE)) {
      const metadata = (await getCanonicalRun(run.runRecord.run_id))?.provenance.metadata;
      if (typeof metadata?.["target"] === "string" && metadata["target"]) targets.add(metadata["target"]);
      for (const listed of Array.isArray(metadata?.["observed_tools"]) ? metadata["observed_tools"] : []) {
        const tool = record(listed);
        if (tool) add(tool["name"], tool);
      }
    }
    for (const call of run.toolCalls) {
      if (!canaries.has(call.tool_name)) add(call.tool_name);
    }
    for (const event of run.traceEvents) {
      if (!event.event_type.startsWith("tool_call_")) continue;
      const name = event.metadata?.["tool_name"] ?? event.node_id;
      if (!canaries.has(name)) add(name); // the proxy made that tool up
    }
  }

  return {
    schema_version: 1,
    target: targets.size === 1 ? [...targets][0]! : `reeprov:${integration.integrationId}`,
    tools: [...tools.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}
