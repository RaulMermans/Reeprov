import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as listInvestigations, POST as createInvestigationRoute } from "@/app/api/investigations/route";
import { GET as getInvestigationRoute, PATCH as patchInvestigation } from "@/app/api/investigations/[investigationId]/route";
import { ProjectStore } from "@/lib/projects/projectStore";
import { fileRunStore } from "@/lib/runs/runStore";
import { runRecordSchema } from "@/lib/proof-layer/schemas";
import { canTransitionStatus } from "@/lib/core/contracts/investigation";
import { POST as importArtifact } from "@/app/api/ingest/import/route";
import { fileIntegrationStore } from "@/lib/integrations/integrationStore";

let tmpDir: string;
const originalStore = process.env["AGENTPULSE_STORE_DIR"];
const originalIngest = process.env["AGENTPULSE_INGEST_KEY"];
const originalAccess = process.env["AGENTPULSE_ACCESS_KEY"];

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s17-inv-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["AGENTPULSE_INGEST_KEY"] = "shared-ingest";
  process.env["AGENTPULSE_ACCESS_KEY"] = "access-key";
});

afterEach(async () => {
  if (originalStore === undefined) delete process.env["AGENTPULSE_STORE_DIR"];
  else process.env["AGENTPULSE_STORE_DIR"] = originalStore;
  process.env["AGENTPULSE_INGEST_KEY"] = originalIngest;
  process.env["AGENTPULSE_ACCESS_KEY"] = originalAccess;
  await rm(tmpDir, { recursive: true, force: true });
});

function dash(path: string, init: RequestInit = {}) {
  return new Request(`http://localhost${path}`, {
    ...init,
    headers: { "x-reeprov-key": "access-key", "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

async function seedProjectAndRun(projectId = "inv-proj", runId = "run_success_ok") {
  await ProjectStore.createProject({ id: projectId, name: "Inv Proj" });
  await fileRunStore.createRun(runRecordSchema.parse({
    run_id: runId,
    workflow_id: "main",
    project_id: projectId,
    project_name: "Inv Proj",
    status: "completed",
    started_at: "2026-01-01T00:00:00.000Z",
    completed_at: "2026-01-01T00:00:01.000Z",
    model_calls_count: 1,
    tool_calls_count: 0,
    evals_passed: 0,
    evals_failed: 0,
    artifact_refs: [],
    summary: "Completed without behavioral proof",
  }));
  return { projectId, runId };
}

describe("investigation lifecycle", () => {
  it("allows non-linear status transitions", () => {
    expect(canTransitionStatus("open", "resolved")).toBe(true);
    expect(canTransitionStatus("open", "archived")).toBe(true);
    expect(canTransitionStatus("archived", "investigating")).toBe(false);
    expect(canTransitionStatus("resolved", "open")).toBe(true);
  });

  it("creates, lists, reloads, and survives a second read (restart analogue)", async () => {
    const { projectId, runId } = await seedProjectAndRun();
    const created = await createInvestigationRoute(dash("/api/investigations", {
      method: "POST",
      body: JSON.stringify({ projectId, baselineRunId: runId, title: "Suspicious success" }),
    }));
    expect(created.status).toBe(201);
    const body = await created.json() as { investigation: { id: string; baselineRunId: string; status: string } };
    expect(body.investigation.baselineRunId).toBe(runId);
    expect(body.investigation.status).toBe("open");

    const listed = await listInvestigations(dash("/api/investigations"));
    const listBody = await listed.json() as { investigations: Array<{ id: string }> };
    expect(listBody.investigations.some((i) => i.id === body.investigation.id)).toBe(true);

    const read = await getInvestigationRoute(dash(`/api/investigations/${body.investigation.id}`), {
      params: Promise.resolve({ investigationId: body.investigation.id }),
    });
    expect(read.status).toBe(200);
    const again = await getInvestigationRoute(dash(`/api/investigations/${body.investigation.id}`), {
      params: Promise.resolve({ investigationId: body.investigation.id }),
    });
    const againBody = await again.json() as { investigation: { title: string } };
    expect(againBody.investigation.title).toBe("Suspicious success");
  });

  it("rejects ingest keys, cross-project attach, and silent concurrent overwrites", async () => {
    const { projectId, runId } = await seedProjectAndRun();
    await ProjectStore.createProject({ id: "other-proj", name: "Other" });
    await fileRunStore.createRun(runRecordSchema.parse({
      run_id: "run_other",
      workflow_id: "main",
      project_id: "other-proj",
      project_name: "Other",
      status: "failed",
      started_at: "2026-01-01T00:00:00.000Z",
      model_calls_count: 0,
      tool_calls_count: 0,
      evals_passed: 0,
      evals_failed: 0,
      artifact_refs: [],
      summary: "other",
    }));
    const created = await createInvestigationRoute(dash("/api/investigations", {
      method: "POST",
      body: JSON.stringify({ projectId, baselineRunId: runId }),
    }));
    const inv = (await created.json() as { investigation: { id: string; version: number } }).investigation;

    const integ = await fileIntegrationStore.createIntegration({ projectId, projectName: "Inv Proj" });
    const generated = await fileIntegrationStore.generateIngestKey(integ.integrationId);
    const ingestPatch = await patchInvestigation(new Request(`http://localhost/api/investigations/${inv.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-reeprov-key": generated!.rawKey },
      body: JSON.stringify({ expectedVersion: inv.version, action: "add_hypothesis", statement: "nope" }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(ingestPatch.status).toBe(403);

    const cross = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: inv.version,
        action: "attach_evidence",
        kind: "execution",
        sourceId: "run_other",
        runId: "run_other",
      }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(cross.status).toBe(403);

    const first = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: inv.version, action: "add_hypothesis", statement: "A" }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(first.status).toBe(200);
    const stale = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: inv.version, action: "add_hypothesis", statement: "B" }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(stale.status).toBe(409);
  });

  it("records hypotheses, pins evidence, archives without deleting the run, and refuses unverified improvement", async () => {
    const { projectId, runId } = await seedProjectAndRun();
    const created = await createInvestigationRoute(dash("/api/investigations", {
      method: "POST",
      body: JSON.stringify({ projectId, baselineRunId: runId }),
    }));
    let inv = (await created.json() as { investigation: { id: string; version: number } }).investigation;
    const hyp = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: inv.version, action: "add_hypothesis", statement: "Tool args ignored impact." }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    inv = (await hyp.json() as { investigation: { id: string; version: number; hypotheses: Array<{ id: string }> } }).investigation;
    const pin = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: inv.version,
        action: "attach_evidence",
        kind: "boundary",
        sourceId: "missing-boundary",
        runId,
        annotation: "Known missing span",
      }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    inv = (await pin.json() as { investigation: { id: string; version: number } }).investigation;
    const verified = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: inv.version,
        action: "resolve",
        resolutionKind: "verified_improvement",
        verificationStatus: "verified",
        summary: "Should fail",
      }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(verified.status).toBe(400);
    const manual = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: inv.version,
        action: "resolve",
        resolutionKind: "manual",
        summary: "Closed without a verified fix.",
      }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    const resolved = await manual.json() as { investigation: { resolution: { kind: string; verificationStatus: string }; version: number; id: string } };
    expect(resolved.investigation.resolution.kind).toBe("manual");
    expect(resolved.investigation.resolution.verificationStatus).toBe("unverified");
    const archived = await patchInvestigation(dash(`/api/investigations/${inv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: resolved.investigation.version, action: "archive" }),
    }), { params: Promise.resolve({ investigationId: inv.id }) });
    expect(archived.status).toBe(200);
    expect(await fileRunStore.getRun(runId)).not.toBeNull();
  });

  it("imports canonical artifacts as start/end trajectory events", async () => {
    await ProjectStore.createProject({ id: "import-proj", name: "Import" });
    const res = await importArtifact(new Request("http://localhost/api/ingest/import", {
      method: "POST",
      headers: { "content-type": "application/json", "x-reeprov-key": "shared-ingest", "x-reeprov-project-id": "import-proj" },
      body: JSON.stringify({
        schema_version: "1.0.0-alpha",
        identity: { run_id: "art_1", project_id: "import-proj", workflow_id: "imported", created_at: "2026-01-01T00:00:00.000Z" },
        execution: { status: "failed", started_at: "2026-01-01T00:00:00.000Z", completed_at: "2026-01-01T00:00:02.000Z", summary: "failed path" },
        provenance: { capture_method: "imported_fixture" },
        trajectory: [{
          step_id: "s1",
          step_index: 0,
          step_type: "tool_call",
          name: "create_ticket",
          started_at: "2026-01-01T00:00:00.000Z",
          completed_at: "2026-01-01T00:00:01.000Z",
          status: "completed",
        }],
      }),
    }));
    expect(res.status).toBe(201);
    const body = await res.json() as { run_id: string };
    const stored = await fileRunStore.getRun(body.run_id);
    expect(stored?.traceEvents.some((e) => e.event_type === "tool_call_started")).toBe(true);
    expect(stored?.traceEvents.some((e) => e.event_type === "tool_call_completed")).toBe(true);
  });
});
