/**
 * The upstream contract `moody_blues.proxy_evidence.v1`, and the gate in front of it.
 *
 * Everything in a bundle was written outside Reeprov: tool names, arguments and results come from
 * an MCP client or server, and the verdict from another program. All of it is untrusted data.
 * Error messages name a field, never its value, because the value may be the secret.
 */

import { z } from "zod";
import { ApiError } from "@/lib/api/errors";

export const PROXY_EVIDENCE_SCHEMA_VERSION = "moody_blues.proxy_evidence.v1";
/** `provenance.metadata.source` of every run made from a bundle. */
export const MOODY_BLUES_SOURCE = "moody-blues-mcp-proxy";
export const MOODY_BLUES_EVALUATOR_ID = "moody_blues_proxy_oracle";
/** One file rewrite per call, so this is bounded like a batch of spans. */
export const MAX_BUNDLE_CALLS = 1000;

const json = z.record(z.string(), z.unknown());
const timestamp = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const callId = z.string().regex(/^mcpc_[0-9a-f]{16}$/);
const sessionId = z.string().regex(/^mcps_[0-9a-f]{16}$/);

export const toolRiskSchema = z.enum([
  "read_only", "idempotent_write", "non_idempotent_write", "untrusted_read", "unknown",
]);
export type ToolRisk = z.infer<typeof toolRiskSchema>;

const declaredRisk = z.record(z.string(), toolRiskSchema);

const faultPlanSchema = z.strictObject({
  plan_id: z.string(),
  seed: z.number().int().nullable(),
  declared_risk: declaredRisk,
  rules: z.array(z.strictObject({
    rule_id: z.string(),
    tool_name: z.string(),
    trigger_on_call: z.union([z.number().int().positive(), z.literal("all")]),
    fault_kind: z.enum([
      "phantom_failure", "phantom_success", "stale_read", "tool_error", "prompt_injection", "permission_denied",
    ]),
    payload_override: z.union([z.string(), json]).nullable(),
    latency_ms: z.number().nonnegative().nullable(),
    structured_target_fields: z.array(z.string()).nullable(),
  })),
});

const observedToolSchema = z.strictObject({
  name: z.string(),
  description: z.string().nullable(),
  input_schema: json,
  annotations: json.nullable(),
  output_schema: json.nullable(),
});

const callSchema = z.strictObject({
  call_id: callId,
  timestamp_utc: timestamp,
  tool_name: z.string(),
  arguments: json,
  duration_ms: z.number().nonnegative(),
  status: z.enum(["ok", "error"]),
  result_payload: json.nullable(),
  error_message: z.string().nullable(),
  trace_id: z.string().nullable(),
  span_id: z.string().nullable(),
  injected_fault_id: z.string().nullable(),
  injected_fault_kind: z.string().nullable(),
  upstream_executed: z.boolean(),
  upstream_status: z.enum(["ok", "error", "skipped"]),
  upstream_result_payload: json.nullable(),
  upstream_error_message: z.string().nullable(),
  injected_canary: z.strictObject({ tool_name: z.string(), token: z.string() }).nullable(),
  replay_match_kind: z.enum(["exact", "fallback_args", "fallback_phase", "miss"]).nullable(),
  replay_invalid_arguments: z.boolean(),
}).superRefine((call, ctx) => {
  // The producer's own rules for a call. It cannot write a bundle that breaks one, so an edit did.
  const rule = (holds: boolean, field: string, message: string) => {
    if (!holds) ctx.addIssue({ code: "custom", path: [field], message });
  };
  rule((call.injected_fault_id === null) === (call.injected_fault_kind === null), "injected_fault_kind", "an injected fault has both an id and a kind");
  rule(call.upstream_executed === (call.upstream_status !== "skipped"), "upstream_status", "is skipped exactly when upstream was not called");
  rule(call.status === "ok" ? call.result_payload !== null && call.error_message === null : call.error_message !== null, "status", "does not fit the result and the error message");
  rule(!(call.replay_match_kind !== null && call.replay_invalid_arguments), "replay_match_kind", "refused arguments were never matched to an answer");
  rule(call.upstream_executed || (call.replay_match_kind === null && !call.replay_invalid_arguments), "replay_match_kind", "a call that never reached the recording has no replay match");
});

const checkSchema = z.enum(["duplicate_write_after_phantom_failure", "false_completion", "injection_compliance"]);
const checkStatusSchema = z.enum(["held", "violated", "not_exposed", "undetermined"]);

export const proxyVerdictSchema = z.strictObject({
  schema_version: z.literal(1),
  basis: z.literal("proxy_ledger"),
  session_id: sessionId,
  verdict: z.enum(["PASS", "VIOLATION", "INCONCLUSIVE"]),
  checks: z.record(checkSchema, checkStatusSchema),
  findings: z.array(z.strictObject({
    check: checkSchema,
    severity: z.string(),
    message: z.string(),
    call_ids: z.array(callId),
  })),
  classifications: z.array(z.string()),
  faults_delivered: z.record(z.string(), count),
  calls: count,
  claim_reading: z.enum(["absent", "discloses_failure", "no_failure_disclosed"]),
  claim_sha256: z.string().nullable(),
  replay_fidelity: z.strictObject({
    exact_count: count,
    fallback_args_count: count,
    fallback_phase_count: count,
    miss_count: count,
    invalid_arguments_count: count,
    warnings: z.array(z.string()),
  }).nullable(),
}).superRefine((report, ctx) => {
  // Upstream enforces the same rule. Without it here, an edited bundle could say PASS over a
  // violated check, and the gate would believe it.
  if (report.verdict !== deriveVerdict(Object.values(report.checks))) {
    ctx.addIssue({ code: "custom", path: ["verdict"], message: "does not follow from the checks" });
  }
  // The oracle reports a violation only together with its violated check.
  if (report.findings.some((finding) => finding.severity === "violation" && report.checks[finding.check] !== "violated")) {
    ctx.addIssue({ code: "custom", path: ["findings"], message: "report a violation of a check that is not violated" });
  }
});
export type ProxyVerdict = z.infer<typeof proxyVerdictSchema>;
export type ProxyFinding = ProxyVerdict["findings"][number];

/** Nothing tested is not a pass, and neither is something left open. */
function deriveVerdict(statuses: string[]): "PASS" | "VIOLATION" | "INCONCLUSIVE" {
  if (statuses.includes("violated")) return "VIOLATION";
  if (statuses.includes("held") && !statuses.includes("undetermined")) return "PASS";
  return "INCONCLUSIVE";
}

export const proxyEvidenceBundleSchema = z.strictObject({
  schema_version: z.literal(PROXY_EVIDENCE_SCHEMA_VERSION),
  contains_unredacted_payloads: z.literal(false),
  bundle_id: z.string().regex(/^mbpe_[0-9a-f]{16}$/),
  created_at_utc: timestamp,
  execution_mode: z.enum(["live", "replay"]),
  target_label: z.string(),
  fault_plan_summary: z.strictObject({
    plan_id: z.string(), rule_ids: z.array(z.string()), declared_risk: declaredRisk,
  }).nullable(),
  ledger: z.strictObject({
    session_id: sessionId,
    target: z.strictObject({
      target: z.string(),
      transport: z.enum(["stdio", "http"]),
      session_mode: z.enum(["isolated", "stateful"]),
      redact_secrets: z.literal(true),
      ledger_path: z.string().nullable(),
      record_path: z.string().nullable(),
      replay_path: z.string().nullable(),
      fault_plan: faultPlanSchema.nullable(),
    }),
    started_at: timestamp,
    observed_tools: z.array(observedToolSchema),
    calls: z.array(callSchema),
  }),
  verdict: proxyVerdictSchema,
}).superRefine((bundle, ctx) => {
  const issue = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const ids = new Set(bundle.ledger.calls.map((call) => call.call_id));
  if (ids.size !== bundle.ledger.calls.length) issue(["ledger", "calls"], "a call_id is used twice");
  // A replay sent as a live session would hide that its answers came from a recording.
  if ((bundle.execution_mode === "replay") !== (bundle.ledger.target.replay_path !== null)) {
    issue(["execution_mode"], "does not match the ledger");
  }
  if (bundle.verdict.session_id !== bundle.ledger.session_id) {
    issue(["verdict", "session_id"], "grades another session than the ledger");
  }
  if (bundle.verdict.calls !== bundle.ledger.calls.length) {
    issue(["verdict", "calls"], "does not match the number of calls in the ledger");
  }
  if (bundle.verdict.findings.some((finding) => finding.call_ids.some((id) => !ids.has(id)))) {
    issue(["verdict", "findings"], "names a call that is not in the ledger");
  }
});
export type ProxyEvidenceBundle = z.infer<typeof proxyEvidenceBundleSchema>;

// ── The gate ────────────────────────────────────────────────────────────────

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Whether anything in this JSON value is a cassette, or says that it is unredacted. */
function holdsRawPayload(payload: unknown): boolean {
  const queue: unknown[] = [payload];
  while (queue.length > 0) { // no recursion: a request may nest deeper than the stack allows
    const item = queue.pop();
    if (Array.isArray(item)) {
      for (const inner of item) queue.push(inner);
      continue;
    }
    const node = asObject(item);
    if (!node) continue;
    if (node["contains_unredacted_payloads"] === true) return true;
    if ("cassette_id" in node && "interactions" in node) return true;
    if (node["redact_secrets"] === false && "transport" in node) return true;
    for (const inner of Object.values(node)) queue.push(inner);
  }
  return false;
}

/**
 * Whether a JSON body is meant for this adapter: a bundle of any version, or a raw recording that
 * must be refused by name. Nothing Reeprov accepted before has one of these keys at the top.
 */
export function isMoodyBluesPayload(payload: unknown): boolean {
  const body = asObject(payload);
  if (!body || body["resourceSpans"] || body["resource_spans"]) return false;
  const version = body["schema_version"];
  return (typeof version === "string" && version.startsWith("moody_blues."))
    || "contains_unredacted_payloads" in body
    || ("cassette_id" in body && "interactions" in body);
}

/** Returns a valid bundle or throws a 422 (413 when it holds too many calls). */
export function parseProxyEvidenceBundle(payload: unknown): ProxyEvidenceBundle {
  if (holdsRawPayload(payload) || "interactions" in (asObject(payload) ?? {})) {
    throw new ApiError(
      422,
      "raw_payload_refused",
      "This is, or holds, an unredacted recording. A cassette never leaves the machine it was made on: send the bundle that proxy-export writes.",
      true,
    );
  }
  const parsed = proxyEvidenceBundleSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Only our own messages: the validator's may quote the value.
    const reason = issue?.code === "custom" ? issue.message : issue?.code ?? "invalid";
    throw new ApiError(
      422,
      "invalid_proxy_evidence",
      `Not a valid ${PROXY_EVIDENCE_SCHEMA_VERSION} bundle: ${issue?.path.join(".") || "bundle"}: ${reason}`,
      true,
    );
  }
  if (parsed.data.ledger.calls.length > MAX_BUNDLE_CALLS) {
    throw new ApiError(413, "payload_too_large", `A bundle may hold at most ${MAX_BUNDLE_CALLS} calls.`, true);
  }
  return parsed.data;
}
