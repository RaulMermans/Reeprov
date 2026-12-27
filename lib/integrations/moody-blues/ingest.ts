/**
 * Moody Blues proxy evidence → one canonical Reeprov run per bundle.
 *
 * Storage goes through `persistNormalizedResult`, like every other ingestion adapter. This module
 * only adds what that path does not carry: the verdict, its eval results and the link between runs
 * of the same proxy session.
 */

import { ApiError } from "@/lib/api/errors";
import { hashPayload } from "@/lib/core/capture/hashing";
import { getCanonicalRun, mutateCanonicalRun } from "@/lib/core/capture/persistence";
import { DEFAULT_CAPTURE_POLICY } from "@/lib/core/capture/policy";
import { sanitizeCanonicalRecord } from "@/lib/core/capture/redaction";
import { refreshCanonicalFromLegacy } from "@/lib/core/capture/runPolicy";
import type { RunEvidence } from "@/lib/core/contracts/evidence";
import { getRunStore, touchIntegrationForProject, type IngestAuthResult } from "@/lib/db/getStores";
import { persistNormalizedResult } from "@/lib/ingest/persist";
import { requireLiveKey, storing } from "@/lib/ingest/storeRunEvidence";
import type { NormalizationResult } from "@/lib/ingest/types";
import type { EvalResult, TraceEvent } from "@/lib/proof-layer/schemas";
import {
  MOODY_BLUES_EVALUATOR_ID,
  MOODY_BLUES_SOURCE,
  PROXY_EVIDENCE_SCHEMA_VERSION,
  parseProxyEvidenceBundle,
  type ProxyEvidenceBundle,
  type ToolRisk,
} from "./contract";
import { describeFidelity, describeFinding, describeOpenChecks, verdictEventId } from "./verdict";

const ADAPTER_VERSION = "1.0.0";
/** Runs of one session share their start time, so an older one is only missed far down the list. */
const SESSION_LOOKUP_LIMIT = 1000;

export interface ProxyEvidenceReceipt {
  ok: true;
  format: typeof PROXY_EVIDENCE_SCHEMA_VERSION;
  run_id: string;
  bundle_id: string;
  session_id: string;
  verdict: ProxyEvidenceBundle["verdict"]["verdict"];
  /** This bundle was already stored. Nothing was added. */
  duplicate: boolean;
  /** The first run of the same proxy session, when this bundle is a later export of it. */
  linked_run_id: string | null;
  events: number;
}

export function proxyRunId(projectId: string, bundleId: string): string {
  const project = projectId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80) || "project";
  return `mbp_${project}_${bundleId.replace(/^mbpe_/, "")}`;
}

/** One format for all events: views sort them as text, and upstream drops zero fractions. */
function iso(value: string): string {
  return new Date(value).toISOString();
}

/** A list, because redaction reads object keys and would blank the risk of a tool `get_token`. */
function riskList(declared: Record<string, ToolRisk>) {
  return Object.entries(declared).map(([tool_name, risk_class]) => ({ tool_name, risk_class }));
}

function headline(bundle: ProxyEvidenceBundle): string {
  const { verdict } = bundle;
  return `Moody Blues MCP proxy (${bundle.execution_mode}): ${verdict.verdict} over ${verdict.calls} tool calls to ${bundle.target_label}`;
}

export function normalizeProxyEvidence(bundle: ProxyEvidenceBundle, projectId: string): NormalizationResult {
  const runId = proxyRunId(projectId, bundle.bundle_id);
  const { ledger, fault_plan_summary: plan } = bundle;
  const startedAt = iso(ledger.started_at);
  const base = { run_id: runId, workflow_id: MOODY_BLUES_SOURCE };
  const common = { source_adapter: MOODY_BLUES_SOURCE, timestamp_provenance: "source" };

  const calls = ledger.calls.map((call, index): TraceEvent => ({
    ...base,
    event_id: call.call_id,
    node_id: call.tool_name,
    timestamp: iso(call.timestamp_utc),
    event_type: call.status === "ok" ? "tool_call_completed" : "tool_call_failed",
    status: call.status === "ok" ? "completed" : "failed",
    duration_ms: Math.round(call.duration_ms), // an integer column on Postgres; exact in the metadata
    output_summary: call.error_message ?? undefined,
    metadata: {
      ...common,
      sequence_index: index,
      call_id: call.call_id,
      tool_name: call.tool_name,
      timestamp_utc: call.timestamp_utc,
      arguments: call.arguments,
      duration_ms: call.duration_ms,
      call_status: call.status,
      result_payload: call.result_payload,
      error_message: call.error_message,
      trace_id: call.trace_id,
      span_id: call.span_id,
      injected_fault_id: call.injected_fault_id,
      injected_fault_kind: call.injected_fault_kind,
      injected_canary_tool: call.injected_canary?.tool_name ?? null,
      upstream_executed: call.upstream_executed,
      upstream_status: call.upstream_status,
      upstream_result_payload: call.upstream_result_payload,
      upstream_error_message: call.upstream_error_message,
      replay_match_kind: call.replay_match_kind,
      replay_invalid_arguments: call.replay_invalid_arguments,
      declared_risk: plan?.declared_risk[call.tool_name] ?? null,
    },
  }));
  const lastAnswer = ledger.calls.reduce(
    (latest, call) => Math.max(latest, Date.parse(call.timestamp_utc) + call.duration_ms),
    Date.parse(ledger.started_at),
  );

  return {
    adapterId: MOODY_BLUES_SOURCE,
    adapterVersion: ADAPTER_VERSION,
    sourceSchemaVersion: bundle.schema_version,
    runId,
    workflowId: MOODY_BLUES_SOURCE,
    summary: sanitizeCanonicalRecord(headline(bundle), DEFAULT_CAPTURE_POLICY),
    events: [
      {
        ...base,
        event_id: `${ledger.session_id}:start`,
        timestamp: startedAt,
        event_type: "run_started",
        status: "started",
        metadata: { ...common, session_id: ledger.session_id, bundle_id: bundle.bundle_id },
      },
      ...calls,
      {
        ...base,
        event_id: `${ledger.session_id}:end`,
        timestamp: new Date(lastAnswer).toISOString(),
        event_type: "run_completed",
        status: "completed",
        metadata: { ...common, session_id: ledger.session_id, bundle_id: bundle.bundle_id },
      },
    ],
    completeness: "complete",
    imported: false,
    warnings: [],
    unsupportedFields: [],
    source: { traceId: ledger.session_id, spanIds: [] },
    provenance: sanitizeCanonicalRecord({
      source: MOODY_BLUES_SOURCE,
      source_adapter: MOODY_BLUES_SOURCE,
      schema_version: bundle.schema_version,
      execution_mode: bundle.execution_mode,
      target_label: bundle.target_label,
      target: ledger.target.target,
      transport: ledger.target.transport,
      session_mode: ledger.target.session_mode,
      bundle_id: bundle.bundle_id,
      bundle_sha256: hashPayload(bundle),
      session_id: ledger.session_id,
      exported_at: bundle.created_at_utc,
      fault_plan_summary: plan && { ...plan, declared_risk: riskList(plan.declared_risk) },
      fault_plan_seed: ledger.target.fault_plan?.seed ?? null,
      fault_rules: ledger.target.fault_plan?.rules ?? [],
      observed_tools: ledger.observed_tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        annotations: tool.annotations,
        // As text for the same reason as `riskList`: a field named `token` is no secret here.
        output_schema_json: tool.output_schema && JSON.stringify(tool.output_schema),
      })),
    }, DEFAULT_CAPTURE_POLICY),
  };
}

/** One failing result per violation, because the issues panel shows one message per result. */
function evalResults(bundle: ProxyEvidenceBundle, runId: string): EvalResult[] {
  const { verdict } = bundle;
  const base = {
    run_id: runId,
    type: "trace_contract" as const,
    metadata: {
      evaluator_id: MOODY_BLUES_EVALUATOR_ID,
      proxy_verdict: verdict.verdict,
      origin: "externally_observed",
      authority: "asserted",
    },
  };
  if (verdict.verdict === "VIOLATION") {
    const violated = Object.entries(verdict.checks).filter(([, status]) => status === "violated").map(([check]) => check);
    return violated.flatMap((check) => {
      const findings = verdict.findings.filter((finding) => finding.check === check && finding.severity === "violation");
      const messages = findings.length > 0 ? findings.map(describeFinding) : [`${check} was violated.`];
      return messages.map((message, index) => ({
        ...base,
        eval_id: `${bundle.bundle_id}:${check}:${index}`,
        name: `Moody Blues: ${check}`,
        passed: false,
        severity: "critical" as const,
        findings: [message],
      }));
    });
  }
  const passed = verdict.verdict === "PASS";
  return [{
    ...base,
    eval_id: `${bundle.bundle_id}:verdict`,
    name: "Moody Blues proxy oracle",
    passed,
    severity: passed ? "info" : "warning",
    findings: [
      ...(passed ? [] : [`INCONCLUSIVE, review required (${describeOpenChecks(verdict)})`]),
      ...verdict.findings.map(describeFinding),
      ...describeFidelity(verdict),
    ],
  }];
}

function verdictEvidence(bundle: ProxyEvidenceBundle, runId: string, prior: RunEvidence | undefined): RunEvidence {
  const { verdict } = bundle;
  const at = iso(bundle.created_at_utc);
  const [eventType, eventStatus, reviewStatus, verification] = ({
    PASS: ["verification.passed", "PASSED", "PASSED", "PASS"],
    VIOLATION: ["verification.failed", "FAILED", "FAILED", "FAIL"],
    // Started and never settled: there is no event type for an open verdict.
    INCONCLUSIVE: ["verification.started", "UNKNOWN", "COMMENTED", "PARTIAL"],
  } as const)[verdict.verdict];
  const events = prior?.verification_events ?? [];
  return sanitizeCanonicalRecord<RunEvidence>({
    plan: prior?.plan,
    test_results: prior?.test_results ?? [],
    approval_events: prior?.approval_events ?? [],
    security_events: prior?.security_events ?? [],
    verification_events: [...events, {
      event_id: verdictEventId(bundle.bundle_id),
      run_id: runId,
      event_type: eventType,
      target_type: "RUN",
      target_id: runId,
      status: eventStatus,
      actor: MOODY_BLUES_EVALUATOR_ID,
      completed_at: at,
      evidence_refs: [...new Set(verdict.findings.flatMap((finding) => finding.call_ids))],
      artifact_refs: [],
      details: { verdict },
      sequence_index: events.length,
      origin: "externally_observed",
      authority: "asserted",
    }],
    review_results: [...(prior?.review_results ?? []), {
      review_id: `mbp_review_${bundle.bundle_id}`,
      run_id: runId,
      review_type: "AUTOMATED",
      reviewer: MOODY_BLUES_EVALUATOR_ID,
      status: reviewStatus,
      findings: [
        ...Object.entries(verdict.checks).map(([check, status]) => ({
          severity: status === "violated" ? "critical" as const : status === "undetermined" ? "warning" as const : "info" as const,
          category: check,
          message: status,
        })),
        ...verdict.findings.map((finding) => ({
          severity: finding.severity === "violation" ? "critical" as const : "warning" as const,
          category: finding.check,
          message: describeFinding(finding),
          evidence_ref: finding.call_ids[0],
        })),
        ...describeFidelity(verdict).map((message) => ({
          severity: "info" as const, category: "replay_fidelity", message,
        })),
      ],
      evidence_refs: [],
      artifact_refs: [],
      created_at: at,
    }],
    final_outcome: {
      // The proxy never knows whether the task was done, not even on a PASS.
      status: verdict.verdict === "VIOLATION" ? "FAILURE" : "UNKNOWN",
      summary: headline(bundle),
      verification_status: verification,
      completed_at: at,
    },
  }, DEFAULT_CAPTURE_POLICY);
}

/** The first stored run of this proxy session, other than this one. */
async function firstRunOfSession(projectId: string, runId: string, bundle: ProxyEvidenceBundle): Promise<string | null> {
  const store = getRunStore();
  const startedAt = Date.parse(iso(bundle.ledger.started_at));
  const candidates = (await store.listRuns({
    projectId, workflowId: MOODY_BLUES_SOURCE, limit: SESSION_LOOKUP_LIMIT,
  })).filter((run) => Date.parse(run.started_at) === startedAt);
  const same = [];
  for (const candidate of candidates) {
    const run = await store.getRun(candidate.run_id);
    if (run?.traceEvents.some((event) => event.metadata?.["session_id"] === bundle.ledger.session_id)) same.push(run);
  }
  // Both of two simultaneous pushes pick the same first run, so they cannot link in a circle.
  same.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
    || a.runRecord.run_id.localeCompare(b.runRecord.run_id));
  const first = same[0]?.runRecord.run_id;
  return first && first !== runId ? first : null;
}

/**
 * Validates and stores a bundle. Safe to repeat: a bundle that is already stored adds nothing, and
 * one that an earlier release stored halfway is completed.
 */
export async function ingestProxyEvidence(
  payload: unknown,
  projectId: string,
  projectName: string,
  auth?: IngestAuthResult,
): Promise<{ status: 200 | 201; receipt: ProxyEvidenceReceipt }> {
  const bundle = parseProxyEvidenceBundle(payload);
  const normalized = normalizeProxyEvidence(bundle, projectId);
  // One change: the same bundle pushed twice at once is stored once, and never without its verdict.
  const stored = await storing([`project:${projectId}`, `run:${normalized.runId}`], async () => {
    if (auth) await requireLiveKey(auth);
    return storeBundle(bundle, normalized, projectId, projectName);
  });
  await touchIntegrationForProject(projectId, { runId: normalized.runId });
  return stored;
}

async function storeBundle(
  bundle: ProxyEvidenceBundle,
  normalized: NormalizationResult,
  projectId: string,
  projectName: string,
): Promise<{ status: 200 | 201; receipt: ProxyEvidenceReceipt }> {
  const { runId } = normalized;
  const runs = getRunStore();
  const receipt = (duplicate: boolean, linked: string | null): ProxyEvidenceReceipt => ({
    ok: true,
    format: PROXY_EVIDENCE_SCHEMA_VERSION,
    run_id: runId,
    bundle_id: bundle.bundle_id,
    session_id: bundle.ledger.session_id,
    verdict: bundle.verdict.verdict,
    duplicate,
    linked_run_id: linked,
    events: bundle.ledger.calls.length,
  });

  if (await runs.getRun(runId)) {
    const stored = await getCanonicalRun(runId);
    const metadata = stored?.provenance.metadata ?? {};
    if (stored?.identity.project_id !== projectId
      || (metadata["bundle_sha256"] && metadata["bundle_sha256"] !== hashPayload(bundle))) {
      throw new ApiError(
        409,
        "bundle_id_conflict",
        "Another bundle is already stored under this bundle_id. The stored run was not changed. Export the session again to get a new bundle_id.",
        true,
      );
    }
    if (stored.evidence?.verification_events.some((event) => event.event_id === verdictEventId(bundle.bundle_id))) {
      return { status: 200, receipt: receipt(true, stored.lineage?.root_run_id ?? null) };
    }
  }

  const outcome = await persistNormalizedResult(normalized, projectId, projectName);
  const evals = evalResults(bundle, runId).map((result) => sanitizeCanonicalRecord(result, DEFAULT_CAPTURE_POLICY));
  const appended = [];
  for (const result of evals) appended.push(await runs.appendEvalResult(runId, result));
  const passed = evals.filter((result) => result.passed).length;
  const [first, last] = [normalized.events[0]!, normalized.events.at(-1)!];
  const durationMs = Date.parse(last.timestamp) - Date.parse(first.timestamp);
  const finished = await runs.completeRun(runId, {
    status: passed === evals.length ? "completed" : "degraded",
    completed_at: last.timestamp,
    total_duration_ms: durationMs,
    summary: normalized.summary,
    tool_calls_count: bundle.ledger.calls.length,
    evals_passed: passed,
    evals_failed: evals.length - passed,
  });
  const saved = await runs.getRun(runId);
  if (outcome.rejected > 0 || outcome.conflicts.length > 0 || appended.some((result) => result.warning) || !finished || !saved) {
    throw new ApiError(503, "persistence_failed", "The bundle could not be stored whole, so nothing was. Push the same bundle again.", true);
  }

  const linked = await firstRunOfSession(projectId, runId, bundle);
  await mutateCanonicalRun(runId, (current) => {
    const refreshed = refreshCanonicalFromLegacy(current, saved);
    if (refreshed.evidence?.verification_events.some((event) => event.event_id === verdictEventId(bundle.bundle_id))) {
      return { value: undefined }; // stored by another server meanwhile
    }
    refreshed.evidence = verdictEvidence(bundle, runId, refreshed.evidence);
    // Only the root: a parent would make this a fork, which it is not. Nothing was run again.
    if (linked) refreshed.lineage = { ...refreshed.lineage, mutations: refreshed.lineage?.mutations ?? [], root_run_id: linked };
    return { artifact: refreshed, value: undefined };
  });
  return { status: 201, receipt: receipt(false, linked) };
}
