"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { EmptyState, ErrorState } from "@/components/os/EmptyState";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { VisualExecutionCanvas } from "@/components/proof-layer/VisualExecutionCanvas";
import { TraceTimeline } from "@/components/proof-layer/TraceTimeline";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { mergeAuthHeaders } from "@/lib/auth/internalKey";
import type { Investigation, ResolvedEvidence } from "@/lib/core/contracts/investigation";
import { buildRunGraph } from "@/lib/runs/runGraph";
import type { SavedRun } from "@/lib/runs/runTypes";

const TABS = ["overview", "timeline", "evidence", "experiments", "verification"] as const;
type Tab = (typeof TABS)[number];

export default function InvestigationDetailPage() {
  return (
    <Suspense fallback={<div className="os-panel">Loading investigation…</div>}>
      <InvestigationDetail />
    </Suspense>
  );
}

function InvestigationDetail() {
  const params = useParams<{ investigationId: string }>();
  const search = useSearchParams();
  const id = params.investigationId;
  const { onUnauthorized, readOnlyDemo } = useDashboardAuth();
  const [investigation, setInvestigation] = useState<Investigation | null>(null);
  const [evidence, setEvidence] = useState<ResolvedEvidence[]>([]);
  const [run, setRun] = useState<SavedRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>((search.get("tab") as Tab) || "overview");
  const [statement, setStatement] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/investigations/${encodeURIComponent(id)}`, { headers: mergeAuthHeaders() });
    if (res.status === 401) {
      onUnauthorized("Access key expired or invalid. Please unlock again.");
      return;
    }
    if (!res.ok) {
      setError("Investigation not found.");
      return;
    }
    const data = await res.json() as { investigation: Investigation; evidence: ResolvedEvidence[] };
    setInvestigation(data.investigation);
    setEvidence(data.evidence);
    const runRes = await fetch(`/api/runs/${encodeURIComponent(data.investigation.baselineRunId)}`, { headers: mergeAuthHeaders() });
    if (runRes.ok) setRun(await runRes.json() as SavedRun);
  }, [id, onUnauthorized]);

  useEffect(() => {
    void load().catch(() => setError("Could not load investigation."));
  }, [load]);

  const graph = useMemo(() => {
    if (!run) return null;
    return buildRunGraph({
      runRecord: run.runRecord,
      traceEvents: run.traceEvents ?? [],
      toolCalls: run.toolCalls ?? [],
      evalResults: run.evalResults ?? [],
    });
  }, [run]);

  async function patch(action: string, extra: Record<string, unknown> = {}) {
    if (!investigation || readOnlyDemo) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/investigations/${encodeURIComponent(investigation.id)}`, {
        method: "PATCH",
        headers: { ...mergeAuthHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: investigation.version, action, ...extra }),
      });
      if (res.status === 409) {
        setError("This investigation changed elsewhere. Reloading.");
        await load();
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        setError(body.error ?? "Update failed.");
        return;
      }
      const data = await res.json() as { investigation: Investigation };
      setInvestigation(data.investigation);
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error && !investigation) return <ErrorState title="Investigation unavailable" body={error} />;
  if (!investigation) return <div className="os-panel">Loading investigation…</div>;

  const replayable = Boolean(run?.traceEvents?.some((e) => e.event_type.includes("model") || e.event_type.includes("tool")));
  const completeness = String((run as { provenance?: { metadata?: Record<string, unknown> } } | null) ?? "");

  return (
    <div>
      <WorkspaceHeader
        title={investigation.title}
        description={`${investigation.status} · ${investigation.projectId} · baseline ${investigation.baselineRunId}`}
      />
      {investigation.fixture ? (
        <p className="os-panel" data-testid="fixture-label">Labeled fixture data. Not evidence from a live acceptance harness.</p>
      ) : null}
      {error ? <p className="os-muted">{error}</p> : null}
      <nav className="os-panel" style={{ display: "flex", gap: 12, marginBottom: 16 }}>
        {TABS.map((t) => (
          <button key={t} type="button" className={tab === t ? "os-connect-btn" : "os-link"} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>

      {tab === "overview" ? (
        <div className="os-grid os-grid-2">
          <section className="os-panel">
            <h2 className="os-h2">Problem</h2>
            <p>{investigation.description || "No description."}</p>
            <p className="os-muted">Observed facts come from the canonical execution. Hypotheses below are operator-authored.</p>
            <p>
              Baseline:{" "}
              <Link className="os-link" href={`/dashboard/runs/${investigation.baselineRunId}`}>{investigation.baselineRunId}</Link>
            </p>
            <p>Resolution: {investigation.resolution
              ? `${investigation.resolution.kind} · verification ${investigation.resolution.verificationStatus}`
              : "open"}</p>
          </section>
          <section className="os-panel">
            <h2 className="os-h2">Hypotheses</h2>
            {investigation.hypotheses.length === 0 ? <EmptyState title="None yet" body="Record a hypothesis. Do not treat it as a root cause." /> : (
              <ul>
                {investigation.hypotheses.map((h) => (
                  <li key={h.id}>
                    <strong>{h.status}</strong> — {h.statement}
                    {h.failureCategory ? <span className="os-muted"> ({h.failureCategory})</span> : null}
                  </li>
                ))}
              </ul>
            )}
            {!readOnlyDemo ? (
              <form onSubmit={(e) => { e.preventDefault(); void patch("add_hypothesis", { statement }); setStatement(""); }}>
                <textarea value={statement} onChange={(e) => setStatement(e.target.value)} placeholder="Hypothesis" required />
                <button className="os-connect-btn" type="submit" disabled={busy}>Record hypothesis</button>
              </form>
            ) : null}
          </section>
        </div>
      ) : null}

      {tab === "timeline" ? (
        <section className="os-panel">
          <p className="os-muted">Observed execution path. Missing spans stay missing. OTLP traces are observation, not replay.</p>
          {graph ? <VisualExecutionCanvas runGraph={graph} traceEvents={run?.traceEvents ?? []} runStatus={run?.runRecord.status ?? "running"} /> : <EmptyState title="No canvas" body="Baseline execution evidence is unavailable." />}
          {run?.traceEvents?.length ? (
            <TraceTimeline traceEvents={run.traceEvents} onSelectEvent={(eventId) => setSelectedEvent(eventId)} />
          ) : null}
          {selectedEvent && !readOnlyDemo ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("attach_evidence", {
              kind: "boundary",
              sourceId: selectedEvent,
              runId: investigation.baselineRunId,
              boundaryId: selectedEvent,
              annotation: "Pinned from timeline",
            })}>Pin selected boundary</button>
          ) : null}
          {!replayable ? <p className="os-muted">Replay is not implied for this evidence.</p> : (
            <Link className="os-link" href={`/dashboard/replay?runId=${investigation.baselineRunId}`}>Open existing replay workflow</Link>
          )}
          <span className="os-muted">{completeness}</span>
        </section>
      ) : null}

      {tab === "evidence" ? (
        <section className="os-panel">
          <table className="os-table">
            <thead><tr><th>Kind</th><th>Source</th><th>Availability</th><th>Annotation</th></tr></thead>
            <tbody>
              {evidence.map((ref) => (
                <tr key={ref.id}>
                  <td>{ref.kind}</td>
                  <td className="os-mono">
                    {ref.runId ? <Link className="os-link" href={`/dashboard/runs/${ref.runId}`}>{ref.sourceId}</Link> : ref.sourceId}
                  </td>
                  <td>{ref.availability}</td>
                  <td>{ref.annotation ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {tab === "experiments" ? (
        <section className="os-panel">
          <p className="os-muted">Sprint 17 stores references. Controlled experimentation is Sprint 18.</p>
          {investigation.experiments.length === 0 ? <EmptyState title="No experiments" body="Attach an existing replay, fork, or comparison by id." /> : (
            <ul>
              {investigation.experiments.map((ex) => (
                <li key={ex.id}>{ex.kind} · candidate {ex.candidateRunId ?? "n/a"} · {ex.mutation ?? ""}</li>
              ))}
            </ul>
          )}
          {!readOnlyDemo ? (
            <AttachForm label="Candidate run id" action={(value) => patch("attach_experiment", { kind: "linked_alternative", candidateRunId: value })} />
          ) : null}
        </section>
      ) : null}

      {tab === "verification" ? (
        <section className="os-panel">
          <p>Comparisons: {investigation.comparisonRefs.join(", ") || "none"}</p>
          <p>Evaluations: {investigation.evaluationRefs.join(", ") || "none"}</p>
          <p>Regressions: {investigation.regressionRefs.join(", ") || "none"}</p>
          {investigation.resolution ? (
            <p data-testid="resolution-kind">
              {investigation.resolution.kind === "verified_improvement" ? "Verified improvement" : `Manual / ${investigation.resolution.kind}`}
              {" "}({investigation.resolution.verificationStatus})
            </p>
          ) : !readOnlyDemo ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("resolve", {
              resolutionKind: "manual",
              summary: "Closed without a verified behavioral improvement.",
              verificationStatus: "unverified",
            })}>Resolve manually (not verified)</button>
          ) : null}
        </section>
      ) : null}

      <section className="os-panel" style={{ marginTop: 16 }}>
        <h2 className="os-h2">Activity</h2>
        <ol>
          {investigation.activity.slice(-20).reverse().map((ev) => (
            <li key={ev.id} className="os-muted">{ev.at} · {ev.type}</li>
          ))}
        </ol>
        {!readOnlyDemo && investigation.status !== "archived" ? (
          <button type="button" className="os-link" onClick={() => void patch("archive")}>Archive (keeps canonical evidence)</button>
        ) : null}
      </section>
    </div>
  );
}

function AttachForm({ label, action }: { label: string; action: (value: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); action(value); setValue(""); }}>
      <label>{label} <input value={value} onChange={(e) => setValue(e.target.value)} required /></label>
      <button type="submit" className="os-link">Attach</button>
    </form>
  );
}
