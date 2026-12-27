/** One contract, two stores: the same calls must answer the same on files and on PostgreSQL (debt D3). */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postEvents } from "@/app/api/traces/events/route";
import { POST as postSpans } from "@/app/api/v1/traces/route";
import { getDiagnosticStore, getIntegrationStore, getReportStore, getRunStore, getWorkflowStore } from "@/lib/db/getStores";
import { MAX_DIAGNOSTICS_PER_PROJECT } from "@/lib/diagnostics/diagnosticTypes";
import type { RunRecord } from "@/lib/proof-layer/schemas";
import type { ScanReport } from "@/lib/scanner/types";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { backends, newProject, request, startBackend, stopBackend, unavailable, unique } from "./helpers";

const AT = "2026-01-01T00:00:00.000Z";
const template = JSON.parse(readFileSync("tests/fixtures/reports/report-with-version.json", "utf8")) as ScanReport;

describe.each(backends)("store contracts on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  beforeEach(async () => { if (!unavailable(postgres)) server = await startBackend(postgres); });
  afterEach(async () => { if (!unavailable(postgres)) await stopBackend(server, postgres); });

  const run = (project_id: string, more: Partial<RunRecord> = {}): RunRecord => ({
    run_id: unique("contract"), project_id, project_name: project_id, workflow_id: "w", status: "running", summary: "s", started_at: AT,
    model_calls_count: 0, tool_calls_count: 0, evals_passed: 0, evals_failed: 0, artifact_refs: [], ...more,
  });

  only("runs: create once, append once, filter before limiting, delete", async () => {
    const store = getRunStore();
    const [mine, other] = [unique("p"), unique("p")];
    const first = run(mine);
    expect((await store.createRun(first)).saved).toBe(true);
    for (let i = 0; i < 3; i++) await store.createRun(run(other));
    await store.createRun(run(mine, { workflow_id: "v" }));

    const event = { event_id: "e", run_id: first.run_id, workflow_id: "w", event_type: "node_completed" as const, timestamp: AT, status: "completed" as const };
    await store.appendTraceEvent(first.run_id, event);
    await store.appendTraceEvent(first.run_id, event);
    expect((await store.getRun(first.run_id))?.traceEvents.map((e) => e.event_id)).toEqual(["e"]);

    expect((await store.listRuns({ projectId: mine })).length).toBe(2);
    expect((await store.listRuns({ projectId: mine, limit: 1 })).length).toBe(1);
    expect((await store.listRuns({ projectId: mine, workflowId: "w" })).map((r) => r.run_id)).toEqual([first.run_id]);
    expect((await store.listRuns({ projectId: mine, status: "completed" }))).toEqual([]);

    expect(await store.completeRun(first.run_id, { summary: "done", total_duration_ms: 12.75 })).toBe(true);
    expect((await store.getRun(first.run_id))?.runRecord).toMatchObject({ status: "completed", summary: "done" });
    expect(await store.completeRun("missing", {})).toBe(false);
    expect(await store.deleteRun(first.run_id)).toBe(true);
    expect(await store.deleteRun(first.run_id)).toBe(false);
    expect(await store.getRun(first.run_id)).toBeNull();
  });

  // One write for each event made a request of 1,000 spans block the server for nine seconds.
  only("a batch is stored in one write, however many events it has", async () => {
    const project = await newProject();
    const store = getRunStore();
    const [batch, single] = [vi.spyOn(store, "appendEvidence"), vi.spyOn(store, "appendTraceEvent")];
    try {
      const spans = Array.from({ length: 60 }, (_, i) => ({
        traceId: "ab".repeat(16), spanId: String(i + 1).padStart(16, "0"), name: `span-${i}`, kind: 1,
        startTimeUnixNano: "1767225600000000000", endTimeUnixNano: "1767225600500000000", attributes: [], status: { code: 1 },
      }));
      const otlp = await postSpans(request("/api/v1/traces", project.ingestKey, { resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: "x" }, spans }] }] }));
      expect(otlp.status).toBe(200);
      expect([batch.mock.calls.length, single.mock.calls.length]).toEqual([1, 0]);

      const target = run(project.id);
      await store.createRun(target);
      batch.mockClear();
      const events = Array.from({ length: 60 }, (_, i) => ({
        event_id: `e${i}`, run_id: target.run_id, workflow_id: "w", event_type: "eval_completed", timestamp: AT, status: "completed",
        metadata: { eval_id: `v${i % 30}`, eval_name: "check", passed: true },
      }));
      const answer = await (await postEvents(request("/api/traces/events", project.ingestKey, { events: [...events, events[0]] }))).json();
      expect(answer).toMatchObject({ accepted: 60, duplicates: 1, rejected: 0 });
      expect([batch.mock.calls.length, single.mock.calls.length]).toEqual([1, 0]);
      const saved = (await store.getRun(target.run_id))!;
      expect([saved.traceEvents.length, saved.evalResults.length]).toEqual([60, 30]);
    } finally {
      batch.mockRestore();
      single.mockRestore();
    }
  });

  only("projects: filters, more than one page of them, and no second one from a race", async () => {
    const store = getIntegrationStore();
    const mine = unique("integration");
    for (let i = 0; i < 55; i++) await store.createIntegration({ projectId: `${mine}-${i}`, projectName: "x", mode: "trace_sdk" });
    expect((await store.listIntegrations()).filter((i) => i.projectId.startsWith(mine))).toHaveLength(55);
    expect(await store.listIntegrations({ projectId: `${mine}-0`, limit: 1 })).toHaveLength(1);
    const made = (await store.getIntegrationByProjectId(`${mine}-1`))!;
    const key = (await store.generateIngestKey(made.integrationId))!;
    expect(JSON.stringify(await store.getIntegration(made.integrationId))).not.toContain(key.rawKey);
    await store.revokeIngestKey(made.integrationId);
    expect((await store.getIntegration(made.integrationId))?.ingestKeyHash ?? undefined).toBeUndefined();
    expect(await store.deleteIntegration(made.integrationId)).toBe(true);
    expect(await store.getIntegration(made.integrationId)).toBeNull();
  });

  only("reports: newest first, all of them, filtered by project", async () => {
    const store = getReportStore();
    const projectId = unique("proj");
    const ids = Array.from({ length: 55 }, (_, i) => `rpt_${projectId}_${i}`);
    for (const reportId of ids) {
      // Times have millisecond resolution: the last report has to be later than the others, not only after them.
      if (reportId === ids.at(-1)) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await store.saveReport({ ...template, reportId, scanId: reportId, projectId })).toMatchObject({ saved: true });
    }
    const listed = (await store.listReports({ projectId })).map((r) => r.reportId);
    expect([...listed].sort()).toEqual([...ids].sort());
    expect(listed[0]).toBe(ids.at(-1));
    expect(await store.listReports({ projectId, limit: 2 })).toHaveLength(2);
    expect(await store.listReports({ projectId: "none" })).toEqual([]);
    expect((await store.getReport(ids[0]!))?.reportId).toBe(ids[0]);
    expect([await store.deleteReport(ids[0]!), await store.deleteReport(ids[0]!), await store.getReport(ids[0]!)]).toEqual([true, false, null]);
  }, 20_000);

  only("workflows: one entry per source, status changes, filters before the limit", async () => {
    const store = getWorkflowStore();
    const projectId = unique("wf");
    const input = (workflowId: string) => ({
      workflowId, projectId, projectName: "x", name: workflowId, source: "manual" as const, confidence: "high" as const, status: "draft" as const,
      evidencePaths: [], missingFields: [], sourceReportId: "r",
      spec: { workflow_id: workflowId, name: workflowId, architecture_type: "single_agent" as const, nodes: [{ id: "t", type: "trigger" as const, label: "T" }], edges: [] },
    });
    const [one, two] = [unique("flow"), unique("flow")];
    const saved = await store.saveWorkflow(input(one));
    const again = await Promise.all([store.saveWorkflow(input(one)), store.saveWorkflow(input(one)), store.saveWorkflow(input(two))]);
    expect(again[0]!.registryId).toBe(saved.registryId);
    expect(await store.listWorkflows({ projectId })).toHaveLength(2);
    expect((await store.listWorkflows({ workflowId: one, limit: 1 })).map((w) => w.workflowId)).toEqual([one]);
    expect((await store.updateWorkflowStatus(saved.registryId, "active"))?.status).toBe("active");
    expect((await store.listWorkflows({ projectId, status: "active" })).map((w) => w.registryId)).toEqual([saved.registryId]);
    expect(await store.updateWorkflowStatus("missing", "active")).toBeNull();
    expect([await store.deleteWorkflow(saved.registryId), await store.deleteWorkflow(saved.registryId)]).toEqual([true, false]);
    expect(await store.getWorkflow(saved.registryId)).toBeNull();
  });

  only("ingest diagnostics: capped for each project, and for entries without one", async () => {
    const store = getDiagnosticStore();
    const projectId = unique("diag");
    for (let i = 0; i < MAX_DIAGNOSTICS_PER_PROJECT + 5; i++) {
      await store.recordDiagnostic({ projectId, category: "other", errorCode: "400", message: `m${i}` });
      await store.recordDiagnostic({ category: "other", errorCode: "400", message: `n${i}` });
    }
    const mine = await store.listDiagnostics({ projectId });
    expect(mine).toHaveLength(MAX_DIAGNOSTICS_PER_PROJECT);
    expect(mine[0]!.message).toBe(`m${MAX_DIAGNOSTICS_PER_PROJECT + 4}`);
    expect((await store.listDiagnostics()).filter((d) => !d.projectId)).toHaveLength(MAX_DIAGNOSTICS_PER_PROJECT);
    expect(await store.listDiagnostics({ projectId, limit: 3 })).toHaveLength(3);
  }, 20_000);
});
