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
import { createInvestigation, addHypothesis } from "@/lib/core/investigation/service";
import { createExperiment } from "@/lib/core/investigation/experimentWorkflow";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s19-rst-"));
  process.env["REEPROV_STORE_DIR"] = tmpDir;
  process.env["REEPROV_HOME"] = tmpDir;
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_ACCESS_KEY"] = "access-key";
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("application restart durability", () => {
  it("reopens an investigation from a new process", async () => {
    await ProjectStore.createProject({ id: "p19r", name: "R" });
    await fileRunStore.createRun(runRecordSchema.parse({
      run_id: "run_r", workflow_id: "w", project_id: "p19r", project_name: "R", status: "failed",
      started_at: "2026-01-01T00:00:00.000Z", model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 1, artifact_refs: [], summary: "fail",
    }));
    await saveCanonicalRun(runArtifactSchema.parse({
      schema_version: "1.0.0-alpha",
      identity: { run_id: "run_r", project_id: "p19r", workflow_id: "w", created_at: "2026-01-01T00:00:00.000Z" },
      execution: { status: "failed", started_at: "2026-01-01T00:00:00.000Z", summary: "fail" },
      provenance: { capture_method: "imported_fixture" },
      trajectory: [{ step_id: "s1", step_index: 0, step_type: "tool_call", name: "t", started_at: "2026-01-01T00:00:00.000Z", status: "failed" }],
      boundaries: [{ boundary_id: "b1", sequence_index: 0, boundary_type: "tool_call", name: "t", timestamp: "2026-01-01T00:00:00.000Z", input: { captured: true } }],
      checkpoints: [{ checkpoint_id: "start", step_id: "s1", run_id: "run_r", capture_kind: "REGISTERED", restorable: false, created_at: "2026-01-01T00:00:00.000Z" }],
    }));
    const inv = await createInvestigation({ projectId: "p19r", baselineRunId: "run_r", title: "restart", actor: "s19" });
    const withH = await addHypothesis(inv.id, inv.version, { statement: "policy ignored impact" }, "s19");
    const created = await createExperiment(withH.id, withH.version, { mode: "independently_captured_candidate" });

    const child = spawn(process.execPath, ["--import", "tsx", "-e", `
      import { getInvestigation } from "./lib/core/investigation/persistence.ts";
      const inv = await getInvestigation(${JSON.stringify(created.investigation.id)});
      if (!inv || inv.hypotheses.length < 1 || inv.workflowExperiments.length < 1) process.exit(2);
      process.stdout.write(JSON.stringify({ id: inv.id, status: inv.status, experiments: inv.workflowExperiments.length }));
    `], {
      cwd: process.cwd(),
      env: { ...process.env, REEPROV_STORE_DIR: tmpDir, REEPROV_HOME: tmpDir, AGENTPULSE_STORE_DIR: tmpDir },
    });
    let stdout = "";
    child.stdout.on("data", (d) => { stdout += String(d); });
    const status = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });
    expect(status, stdout).toBe(0);
    expect(JSON.parse(stdout).experiments).toBe(1);
  });
});
