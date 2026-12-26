import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _resetContentStore } from "@/lib/core/capture/contentStore";
import { saveCanonicalRun } from "@/lib/core/capture/persistence";
import { runArtifactSchema, type RunArtifact } from "@/lib/core/contracts/runArtifact";
import { evalSuiteSchema, type EvalSuite } from "@/lib/core/contracts/evalDefinitions";
import { _resetDbClient, closeDb } from "@/lib/db/client";
import { _resetMigrationFlag, ensureSchema } from "@/lib/db/migrate";

export const ACCESS_KEY = "s26-access-key";
export const INGEST_KEY = "s26-ingest-key";
const AT = "2026-01-01T00:00:00.000Z";

/** Points every store at a fresh directory and returns its cleanup. */
export async function useTempStore(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  // Other test files install an in-memory content store, and modules are shared.
  _resetContentStore();
  const dir = await mkdtemp(join(tmpdir(), "s26-"));
  for (const key of ["REEPROV_STORE_DIR", "REEPROV_HOME", "AGENTPULSE_STORE_DIR", "AGENTPULSE_HOME"]) process.env[key] = dir;
  process.env["REEPROV_ACCESS_KEY"] = ACCESS_KEY;
  process.env["REEPROV_INGEST_KEY"] = INGEST_KEY;
  delete process.env["DATABASE_URL"];
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) };
}

export function artifact(runId: string, projectId: string, overrides: Record<string, unknown> = {}): RunArtifact {
  return runArtifactSchema.parse({
    schema_version: "1.0.0-alpha",
    identity: { run_id: runId, project_id: projectId, workflow_id: "w", created_at: AT },
    execution: { status: "completed", started_at: AT, completed_at: AT, summary: "" },
    provenance: { capture_method: "imported_fixture" },
    trajectory: [{ step_id: `${runId}_s1`, step_index: 0, step_type: "tool_call", name: "t", started_at: AT, status: "completed" }],
    evidence: { final_outcome: { status: "SUCCESS", verification_status: "NOT_RUN", completed_at: AT, payload: { severity: "high" } } },
    ...overrides,
  });
}

export async function storeRun(runId: string, projectId: string, overrides: Record<string, unknown> = {}): Promise<RunArtifact> {
  const run = artifact(runId, projectId, overrides);
  await saveCanonicalRun(run);
  return run;
}

/** One deterministic assertion on the recorded outcome payload. */
export function suite(id = "s26-suite"): EvalSuite {
  return evalSuiteSchema.parse({
    suite_id: id,
    name: id,
    version: 1,
    created_at: AT,
    content_hash: "h",
    pass_policy: { mode: "ALL_REQUIRED_PASS" },
    definitions: [{
      eval_definition_id: "severity", version: 1, name: "severity", family: "task_success", target_scope: "RUN",
      grader_type: "deterministic", severity: "fail", created_at: AT, content_hash: "h",
      grader_config: { type: "EXACT_MATCH", field: "evidence.final_outcome.payload.severity", expected: "high" },
    }],
  });
}

export const outcome = (severity: string) => ({
  evidence: { final_outcome: { status: "SUCCESS", verification_status: "NOT_RUN", completed_at: AT, payload: { severity } } },
});

export function post(path: string, body: unknown, key = ACCESS_KEY, headers: Record<string, string> = {}): Request {
  return new Request(`http://127.0.0.1:3000${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:3000", "x-reeprov-key": key, ...headers },
    body: JSON.stringify(body),
  });
}

/**
 * Live PostgreSQL for parity tests. `REEPROV_TEST_DATABASE_URL` must be set
 * explicitly; without it these suites are reported as skipped, never passed.
 */
export const PG_URL = process.env["REEPROV_TEST_DATABASE_URL"];

export async function usePostgres(): Promise<void> {
  process.env["DATABASE_URL"] = PG_URL!;
  _resetDbClient();
  _resetMigrationFlag();
  await ensureSchema();
}

export async function stopPostgres(): Promise<void> {
  await closeDb().catch(() => undefined);
  _resetDbClient();
  _resetMigrationFlag();
  delete process.env["DATABASE_URL"];
}
