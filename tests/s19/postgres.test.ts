import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectStore } from "@/lib/projects/projectStore";
import { fileRunStore } from "@/lib/runs/runStore";
import { runRecordSchema } from "@/lib/proof-layer/schemas";
import { saveCanonicalRun } from "@/lib/core/capture/persistence";
import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";
import { createInvestigation } from "@/lib/core/investigation/service";
import { getInvestigation, saveInvestigation, InvestigationConcurrencyError } from "@/lib/core/investigation/persistence";
import { _resetDbClient, closeDb } from "@/lib/db/client";
import { _resetMigrationFlag, ensureSchema } from "@/lib/db/migrate";

const DATABASE_URL = process.env["S19_DATABASE_URL"] ?? "postgres://postgres:reeprov@127.0.0.1:55432/reeprov";

async function postgresUp() {
  try {
    process.env["DATABASE_URL"] = DATABASE_URL;
    _resetDbClient();
    _resetMigrationFlag();
    await ensureSchema();
    return true;
  } catch {
    return false;
  }
}

describe("PostgreSQL investigation persistence", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "s19-pg-"));
    process.env["REEPROV_STORE_DIR"] = tmpDir;
    process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
    process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
    process.env["REEPROV_ACCESS_KEY"] = "access-key";
  });

  afterEach(async () => {
    await closeDb().catch(() => undefined);
    _resetDbClient();
    _resetMigrationFlag();
    delete process.env["DATABASE_URL"];
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("migrates, persists, and rejects concurrent versions", async () => {
    if (!(await postgresUp())) return;
    try { await ProjectStore.createProject({ id: "p19pg", name: "PG" }); } catch { /* leftover from a prior PG run */ }
    await fileRunStore.createRun(runRecordSchema.parse({
      run_id: "run_pg", workflow_id: "w", project_id: "p19pg", project_name: "PG", status: "completed",
      started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], summary: "pg",
    }));
    await saveCanonicalRun(runArtifactSchema.parse({
      schema_version: "1.0.0-alpha",
      identity: { run_id: "run_pg", project_id: "p19pg", workflow_id: "w", created_at: "2026-01-01T00:00:00.000Z" },
      execution: { status: "completed", started_at: "2026-01-01T00:00:00.000Z", summary: "" },
      provenance: { capture_method: "imported_fixture" },
      trajectory: [{ step_id: "s1", step_index: 0, step_type: "tool_call", name: "t", started_at: "2026-01-01T00:00:00.000Z", status: "completed" }],
      boundaries: [{ boundary_id: "b1", sequence_index: 0, boundary_type: "tool_call", name: "t", timestamp: "2026-01-01T00:00:00.000Z", input: { captured: true } }],
    }));
    const inv = await createInvestigation({ projectId: "p19pg", baselineRunId: "run_pg", title: "pg", actor: "s19" });
    const fromDb = await getInvestigation(inv.id);
    expect(fromDb?.title).toBe("pg");
    expect(fromDb?.version).toBe(inv.version);

    const stale = { ...inv, title: "stale", version: inv.version + 1 };
    const fresh = { ...inv, title: "fresh", version: inv.version + 1 };
    await saveInvestigation(fresh, inv.version);
    await expect(saveInvestigation(stale, inv.version)).rejects.toBeInstanceOf(InvestigationConcurrencyError);

    const child = spawn(process.execPath, ["--import", "tsx", "-e", `
      import { getInvestigation } from "./lib/core/investigation/persistence.ts";
      const inv = await getInvestigation(${JSON.stringify(inv.id)});
      if (!inv || inv.title !== "fresh") process.exit(2);
      process.stdout.write(JSON.stringify({ id: inv.id, version: inv.version }));
    `], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL, REEPROV_STORE_DIR: tmpDir, AGENTPULSE_STORE_DIR: tmpDir },
    });
    const status = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });
    expect(status).toBe(0);
  }, 30_000);
});
