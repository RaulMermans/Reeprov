/**
 * Postgres-backed run store.
 *
 * Implements the same RunStore interface as fileRunStore.
 * Used in production when DATABASE_URL is set.
 *
 * Schema:
 *   ap_runs          — one row per run (columns mirror RunRecord fields)
 *   ap_trace_events  — one row per event (FK → ap_runs)
 *   ap_tool_calls    — one row per tool call (FK → ap_runs)
 *   ap_eval_results  — one row per eval result (FK → ap_runs)
 */

import { getDb, runInTransaction } from "@/lib/db/client";
import { ensureSchema } from "@/lib/db/migrate";
import type { TraceEvent, ToolCallRecord, EvalResult, RunRecord } from "@/lib/proof-layer/schemas";
import { deleteStoredRun } from "./deleteRun";
import { terminalStatus } from "./runStore";
import type postgres from "postgres";
import type { AppendResult, RunStore, RunSummary, SavedRun, SaveRunResult } from "./runTypes";

// ── Row → Domain mappers ──────────────────────────────────────────────────────

export function safeJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  if (typeof value === "object") return value as T;
  return fallback;
}

function objectOrUndefined(value: unknown): Record<string, unknown> | undefined {
  const parsed = safeJson<Record<string, unknown> | null>(value, null);
  return parsed && !Array.isArray(parsed) && typeof parsed === "object" ? parsed : undefined;
}

function arrayOrEmpty<T>(value: unknown): T[] {
  const parsed = safeJson<unknown>(value, []);
  return Array.isArray(parsed) ? parsed as T[] : [];
}

function isoString(value: unknown, fallback = new Date(0).toISOString()): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
  }
  return fallback;
}

function optionalIsoString(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return isoString(value);
}

function numberOrUndefined(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function numberOrZero(value: unknown): number {
  return numberOrUndefined(value) ?? 0;
}

function booleanOrFalse(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "true";
  if (typeof value === "number") return value !== 0;
  return false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToRunRecord(row: Record<string, any>): RunRecord {
  return {
    run_id: (row["run_id"] as string) ?? "",
    workflow_id: (row["workflow_id"] as string) ?? "",
    project_id: (row["project_id"] as string) ?? "",
    project_name: (row["project_name"] as string) ?? "",
    // Canonical runs can also be cancelled or timed out; the legacy record calls both failed.
    status: row["status"] === "cancelled" || row["status"] === "timed_out"
      ? "failed"
      : (row["status"] as RunRecord["status"]) ?? "running",
    summary: (row["summary"] as string) || "",
    started_at: isoString(row["started_at"]),
    completed_at: optionalIsoString(row["completed_at"]),
    total_cost_usd: numberOrUndefined(row["total_cost_usd"]),
    total_duration_ms: numberOrUndefined(row["total_duration_ms"]),
    model_calls_count: numberOrZero(row["model_calls_count"]),
    tool_calls_count: numberOrZero(row["tool_calls_count"]),
    evals_passed: numberOrZero(row["evals_passed"]),
    evals_failed: numberOrZero(row["evals_failed"]),
    approval_status: (row["approval_status"] as RunRecord["approval_status"]) ?? undefined,
    artifact_refs: arrayOrEmpty<string>(row["artifact_refs"]),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToRunSummary(row: Record<string, any>, traceEventCount: number): RunSummary {
  const runRecord = rowToRunRecord(row);
  return {
    run_id: runRecord.run_id,
    workflow_id: runRecord.workflow_id,
    project_id: runRecord.project_id,
    project_name: runRecord.project_name,
    status: runRecord.status,
    started_at: runRecord.started_at,
    completed_at: runRecord.completed_at,
    total_duration_ms: runRecord.total_duration_ms,
    total_cost_usd: runRecord.total_cost_usd,
    model_calls_count: runRecord.model_calls_count,
    tool_calls_count: runRecord.tool_calls_count,
    evals_passed: runRecord.evals_passed,
    evals_failed: runRecord.evals_failed,
    trace_event_count: traceEventCount,
    summary: runRecord.summary,
    createdAt: isoString(row["created_at"]),
    updatedAt: isoString(row["updated_at"]),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToTraceEvent(row: Record<string, any>): TraceEvent {
  return {
    event_id: (row["event_id"] as string) ?? "",
    run_id: (row["run_id"] as string) ?? "",
    workflow_id: (row["workflow_id"] as string) ?? "",
    event_type: (row["event_type"] as TraceEvent["event_type"]) ?? "error",
    status: (row["status"] as TraceEvent["status"]) ?? undefined,
    node_id: (row["node_id"] as string | null) ?? undefined,
    agent_id: (row["agent_id"] as string | null) ?? undefined,
    parent_event_id: (row["parent_event_id"] as string | null) ?? undefined,
    timestamp: isoString(row["timestamp"]),
    duration_ms: numberOrUndefined(row["duration_ms"]),
    cost_usd: numberOrUndefined(row["cost_usd"]),
    input_summary: (row["input_summary"] as string | null) ?? undefined,
    output_summary: (row["output_summary"] as string | null) ?? undefined,
    metadata: objectOrUndefined(row["metadata"]),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToToolCall(row: Record<string, any>): ToolCallRecord {
  const toolCall = {
    tool_call_id: (row["tool_call_id"] as string) ?? "",
    run_id: (row["run_id"] as string) ?? "",
    node_id: (row["node_id"] as string) ?? "",
    tool_name: (row["tool_name"] as string) ?? "",
    permission_class: (row["permission_class"] as ToolCallRecord["permission_class"]) ?? "read_only",
    input_summary: (row["input_summary"] as string | null) ?? undefined,
    output_summary: (row["output_summary"] as string | null) ?? undefined,
    status: (row["status"] as ToolCallRecord["status"]) ?? "pending",
    error: (row["error"] as string | null) ?? undefined,
    started_at: isoString(row["started_at"]),
    completed_at: optionalIsoString(row["completed_at"]),
    duration_ms: numberOrUndefined(row["duration_ms"]),
    metadata: objectOrUndefined(row["metadata"]),
  } as ToolCallRecord & { metadata?: Record<string, unknown> };
  return toolCall;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToEvalResult(row: Record<string, any>): EvalResult {
  const evalResult = {
    eval_id: (row["eval_id"] as string) ?? "",
    run_id: (row["run_id"] as string) ?? "",
    node_id: (row["node_id"] as string | null) ?? undefined,
    name: (row["name"] as string) ?? "",
    type: (row["type"] as EvalResult["type"]) ?? "output_quality",
    score: numberOrUndefined(row["score"]),
    passed: booleanOrFalse(row["passed"]),
    severity: (row["severity"] as EvalResult["severity"]) ?? "info",
    findings: arrayOrEmpty<string>(row["findings"]),
    recommendation: (row["recommendation"] as string | null) ?? undefined,
    canonical_family: (row["canonical_family"] as string | null) ?? undefined,
    metadata: objectOrUndefined(row["metadata"]),
  } as EvalResult & { metadata?: Record<string, unknown> };
  return evalResult;
}

type SqlHandle = postgres.Sql | postgres.TransactionSql;

/** INTEGER columns reject the fractional milliseconds SDK timers produce. */
export const wholeMs = (value: number | undefined) => (value === undefined ? null : Math.round(value));
const jsonOrNull = (sql: SqlHandle, value: unknown) => (value === undefined || value === null ? null : sql.json(value as never));
const dateOrNull = (value: string | undefined) => (value ? new Date(value) : null);

/** Each insert returns whether a row was stored; false means the id already existed. */
async function insertEvent(sql: SqlHandle, runId: string, event: TraceEvent): Promise<boolean> {
  const rows = await sql`
    INSERT INTO ap_trace_events (
      event_id, run_id, workflow_id, event_type, status, node_id, agent_id, parent_event_id,
      timestamp, duration_ms, cost_usd, input_summary, output_summary, metadata
    ) VALUES (
      ${event.event_id}, ${runId}, ${event.workflow_id}, ${event.event_type}, ${event.status ?? null},
      ${event.node_id ?? null}, ${event.agent_id ?? null}, ${event.parent_event_id ?? null},
      ${new Date(event.timestamp)}, ${wholeMs(event.duration_ms)}, ${event.cost_usd ?? null},
      ${event.input_summary ?? null}, ${event.output_summary ?? null}, ${jsonOrNull(sql, event.metadata)}
    )
    ON CONFLICT (event_id, run_id) DO NOTHING
    RETURNING event_id
  `;
  return rows.length > 0;
}

async function insertToolCall(sql: SqlHandle, runId: string, toolCall: ToolCallRecord): Promise<boolean> {
  const metadata = (toolCall as ToolCallRecord & { metadata?: unknown }).metadata;
  const rows = await sql`
    INSERT INTO ap_tool_calls (
      tool_call_id, run_id, node_id, tool_name, permission_class, input_summary, output_summary,
      status, error, started_at, completed_at, duration_ms, metadata
    ) VALUES (
      ${toolCall.tool_call_id}, ${runId}, ${toolCall.node_id}, ${toolCall.tool_name}, ${toolCall.permission_class},
      ${toolCall.input_summary ?? null}, ${toolCall.output_summary ?? null}, ${toolCall.status}, ${toolCall.error ?? null},
      ${dateOrNull(toolCall.started_at)}, ${dateOrNull(toolCall.completed_at)}, ${wholeMs(toolCall.duration_ms)},
      ${jsonOrNull(sql, metadata)}
    )
    ON CONFLICT (tool_call_id, run_id) DO NOTHING
    RETURNING tool_call_id
  `;
  return rows.length > 0;
}

async function insertEval(sql: SqlHandle, runId: string, evalResult: EvalResult): Promise<boolean> {
  const metadata = (evalResult as EvalResult & { metadata?: unknown }).metadata;
  const rows = await sql`
    INSERT INTO ap_eval_results (
      eval_id, run_id, node_id, name, type, score, passed, severity, findings, recommendation, metadata, canonical_family
    ) VALUES (
      ${evalResult.eval_id}, ${runId}, ${evalResult.node_id ?? null}, ${evalResult.name}, ${evalResult.type},
      ${evalResult.score ?? null}, ${evalResult.passed}, ${evalResult.severity}, ${sql.json(evalResult.findings)},
      ${evalResult.recommendation ?? null}, ${jsonOrNull(sql, metadata)}, ${evalResult.canonical_family ?? null}
    )
    ON CONFLICT (eval_id, run_id) DO NOTHING
    RETURNING eval_id
  `;
  return rows.length > 0;
}

/**
 * Stores the legacy projection of a canonical artifact. Records that were
 * ingested directly keep their row; only missing ones are added.
 */
export async function insertProjectedRecords(sql: SqlHandle, run: SavedRun): Promise<void> {
  const runId = run.runRecord.run_id;
  const known = async (table: string, column: string) =>
    new Set((await sql`SELECT ${sql(column)} AS id FROM ${sql(table)} WHERE run_id = ${runId}`).map((r) => r["id"] as string));
  const events = await known("ap_trace_events", "event_id");
  for (const event of run.traceEvents) if (!events.has(event.event_id)) await insertEvent(sql, runId, event);
  const tools = await known("ap_tool_calls", "tool_call_id");
  for (const tool of run.toolCalls) if (!tools.has(tool.tool_call_id)) await insertToolCall(sql, runId, tool);
  const evals = await known("ap_eval_results", "eval_id");
  for (const result of run.evalResults) if (!evals.has(result.eval_id)) await insertEval(sql, runId, result);
}

async function append(runId: string, insert: (sql: SqlHandle) => Promise<boolean>): Promise<AppendResult> {
  try {
    await ensureSchema();
    const appended = await runInTransaction(async () => {
      await getDb()`UPDATE ap_runs SET updated_at = NOW() WHERE run_id = ${runId}`;
      return insert(getDb());
    });
    return { appended, run_id: runId };
  } catch (err) {
    const warning = err instanceof Error ? err.message : "Unknown persistence error";
    return { appended: false, run_id: runId, warning };
  }
}

async function finishRun(runId: string, status: RunRecord["status"], patch: Partial<RunRecord>): Promise<boolean> {
  try {
    await ensureSchema();
    const now = new Date();
    const result = await getDb()`
      UPDATE ap_runs SET
        status            = ${status},
        completed_at      = ${patch.completed_at ? new Date(patch.completed_at) : now},
        total_cost_usd    = COALESCE(${patch.total_cost_usd ?? null}, total_cost_usd),
        total_duration_ms = COALESCE(${wholeMs(patch.total_duration_ms)}, total_duration_ms),
        model_calls_count = COALESCE(${patch.model_calls_count ?? null}, model_calls_count),
        tool_calls_count  = COALESCE(${patch.tool_calls_count ?? null}, tool_calls_count),
        evals_passed      = COALESCE(${patch.evals_passed ?? null}, evals_passed),
        evals_failed      = COALESCE(${patch.evals_failed ?? null}, evals_failed),
        artifact_refs     = COALESCE(${patch.artifact_refs ?? null}, artifact_refs),
        summary           = COALESCE(${patch.summary ?? null}, summary),
        error_summary     = COALESCE(${((patch as Record<string, unknown>)["error_summary"] as string) ?? null}, error_summary),
        updated_at        = ${now}
      WHERE run_id = ${runId}
    `;
    return result.count > 0;
  } catch {
    return false;
  }
}

/** Writes a run's own row exactly as given, times included. Returns false when the id is taken. */
export async function insertRunRow(sql: SqlHandle, { runRecord: r, createdAt, updatedAt }: SavedRun): Promise<boolean> {
  const { count } = await sql`
    INSERT INTO ap_runs ${sql(runRow(r, createdAt, updatedAt))} ON CONFLICT (run_id) DO NOTHING`;
  return count > 0;
}

export async function restoreRunRow(sql: SqlHandle, { runRecord: r, createdAt, updatedAt }: SavedRun): Promise<void> {
  const { run_id, ...row } = runRow(r, createdAt, updatedAt);
  await sql`UPDATE ap_runs SET ${sql(row)} WHERE run_id = ${run_id}`;
}

const runRow = (r: RunRecord, createdAt: string, updatedAt: string) => ({
  run_id: r.run_id, project_id: r.project_id, workflow_id: r.workflow_id, project_name: r.project_name,
  status: r.status, summary: r.summary, started_at: new Date(r.started_at), completed_at: r.completed_at ? new Date(r.completed_at) : null,
  total_cost_usd: r.total_cost_usd ?? null, total_duration_ms: wholeMs(r.total_duration_ms),
  model_calls_count: r.model_calls_count, tool_calls_count: r.tool_calls_count, evals_passed: r.evals_passed, evals_failed: r.evals_failed,
  approval_status: r.approval_status ?? null, artifact_refs: r.artifact_refs, created_at: new Date(createdAt), updated_at: new Date(updatedAt),
});

// ── Postgres implementation ───────────────────────────────────────────────────

export const pgRunStore: RunStore = {

  async createRun(runRecord: RunRecord): Promise<SaveRunResult> {
    try {
      await ensureSchema();
      const sql = getDb();
      const now = new Date();

      await sql`
        INSERT INTO ap_runs (
          run_id, project_id, workflow_id, project_name, status, summary,
          started_at, completed_at, total_cost_usd, total_duration_ms,
          model_calls_count, tool_calls_count, evals_passed, evals_failed,
          approval_status, artifact_refs, error_summary, created_at, updated_at
        ) VALUES (
          ${runRecord.run_id},
          ${runRecord.project_id},
          ${runRecord.workflow_id},
          ${runRecord.project_name},
          ${runRecord.status},
          ${runRecord.summary},
          ${new Date(runRecord.started_at)},
          ${runRecord.completed_at ? new Date(runRecord.completed_at) : null},
          ${runRecord.total_cost_usd ?? null},
          ${wholeMs(runRecord.total_duration_ms)},
          ${runRecord.model_calls_count},
          ${runRecord.tool_calls_count},
          ${runRecord.evals_passed},
          ${runRecord.evals_failed},
          ${runRecord.approval_status ?? null},
          ${runRecord.artifact_refs},
          ${null},
          ${now},
          ${now}
        )
        ON CONFLICT (run_id) DO NOTHING
      `;

      return { saved: true, run_id: runRecord.run_id };
    } catch (err) {
      const warning = err instanceof Error ? err.message : "Unknown persistence error";
      return { saved: false, run_id: runRecord.run_id, warning };
    }
  },

  appendTraceEvent: (runId, event) => append(runId, (sql) => insertEvent(sql, runId, event)),
  appendEvidence: (runId, { events, evalResults = [] }) => append(runId, async (sql) => {
    let appended = false;
    for (const event of events) appended = (await insertEvent(sql, runId, event)) || appended;
    for (const evalResult of evalResults) appended = (await insertEval(sql, runId, evalResult)) || appended;
    return appended;
  }),
  appendToolCallRecord: (runId, toolCall) => append(runId, (sql) => insertToolCall(sql, runId, toolCall)),
  appendEvalResult: (runId, evalResult) => append(runId, (sql) => insertEval(sql, runId, evalResult)),

  completeRun: (runId, patch) => finishRun(runId, terminalStatus(patch.status), patch),
  failRun: (runId, patch) => finishRun(runId, "failed", patch),

  /** A database error propagates: an outage must not look like a missing run. */
  async getRun(runId: string): Promise<SavedRun | null> {
    await ensureSchema();
    const sql = getDb();
    const runRows = await sql`SELECT * FROM ap_runs WHERE run_id = ${runId} LIMIT 1`;
    if (runRows.length === 0) return null;

    const runRow = runRows[0] as Record<string, unknown>;
    const runRecord = rowToRunRecord(runRow);
    const [eventRows, toolRows, evalRows] = await Promise.all([
      sql`SELECT * FROM ap_trace_events WHERE run_id = ${runId} ORDER BY ingest_seq`,
      sql`SELECT * FROM ap_tool_calls WHERE run_id = ${runId} ORDER BY ingest_seq`,
      sql`SELECT * FROM ap_eval_results WHERE run_id = ${runId} ORDER BY ingest_seq`,
    ]);

    return {
      runRecord,
      traceEvents: eventRows.map((r) => rowToTraceEvent(r as Record<string, unknown>)),
      toolCalls: toolRows.map((r) => rowToToolCall(r as Record<string, unknown>)),
      evalResults: evalRows.map((r) => rowToEvalResult(r as Record<string, unknown>)),
      artifactRefs: runRecord.artifact_refs,
      createdAt: isoString(runRow["created_at"]),
      updatedAt: isoString(runRow["updated_at"]),
    };
  },

  async listRuns(
    filters?: { projectId?: string; workflowId?: string; status?: string; limit?: number },
  ): Promise<RunSummary[]> {
    await ensureSchema();
    const sql = getDb();
    const status = filters?.status === "failed" ? ["failed", "cancelled", "timed_out"] : filters?.status ? [filters.status] : null;
    const rows = await sql`
      SELECT r.*,
        (SELECT COUNT(*) FROM ap_trace_events te WHERE te.run_id = r.run_id)::int AS trace_event_count
      FROM ap_runs r
      WHERE TRUE
        ${filters?.projectId ? sql`AND r.project_id = ${filters.projectId}` : sql``}
        ${filters?.workflowId ? sql`AND r.workflow_id = ${filters.workflowId}` : sql``}
        ${status ? sql`AND r.status IN ${sql(status)}` : sql``}
      ORDER BY r.started_at DESC
      ${filters?.limit && filters.limit > 0 ? sql`LIMIT ${filters.limit}` : sql``}
    `;
    return rows.map((r) => {
      const row = r as Record<string, unknown>;
      return rowToRunSummary(row, Number(row["trace_event_count"] ?? 0));
    });
  },

  deleteRun: deleteStoredRun,
};
