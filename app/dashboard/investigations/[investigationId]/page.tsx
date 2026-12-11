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
import type { InvestigationExperiment, VerificationRecord } from "@/lib/core/contracts/investigationExperiment";
import { buildRunGraph } from "@/lib/runs/runGraph";
import type { SavedRun } from "@/lib/runs/runTypes";

const TABS = ["overview", "timeline", "evidence", "experiments", "replay", "compare", "evaluate", "verify"] as const;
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
  const [replayEligibility, setReplayEligibility] = useState<{ verdict?: string; note?: string } | null>(null);
  const [checkpoints, setCheckpoints] = useState<Array<{ checkpoint_id: string; status: string; advertised_restorable: boolean }>>([]);
  const [verificationAudit, setVerificationAudit] = useState<{ classification: string; current?: VerificationRecord } | null>(null);
  const [adapter, setAdapter] = useState("examples/external-agents/incident-triage/adapter.mjs");
  const [suiteId, setSuiteId] = useState("incident-triage-domain");
  const [checkpointId, setCheckpointId] = useState("after_evidence");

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
    const data = await res.json() as {
      investigation: Investigation;
      evidence: ResolvedEvidence[];
      replayEligibility?: { verdict?: string; note?: string };
      checkpoints?: Array<{ checkpoint_id: string; status: string; advertised_restorable: boolean }>;
      verificationAudit?: { classification: string; current?: VerificationRecord };
    };
    setInvestigation(data.investigation);
    setEvidence(data.evidence);
    setReplayEligibility(data.replayEligibility ?? null);
    setCheckpoints(data.checkpoints ?? []);
    setVerificationAudit(data.verificationAudit ?? null);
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

      {tab === "experiments" || tab === "replay" || tab === "compare" || tab === "evaluate" || tab === "verify" ? (
        <ExperimentWorkspace
          investigation={investigation}
          tab={tab}
          readOnlyDemo={Boolean(readOnlyDemo)}
          busy={busy}
          replayEligibility={replayEligibility}
          checkpoints={checkpoints}
          verificationAudit={verificationAudit}
          adapter={adapter}
          setAdapter={setAdapter}
          suiteId={suiteId}
          setSuiteId={setSuiteId}
          checkpointId={checkpointId}
          setCheckpointId={setCheckpointId}
          patch={patch}
        />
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

function latestExperiment(investigation: Investigation): InvestigationExperiment | undefined {
  return investigation.workflowExperiments.at(-1);
}

function ExperimentWorkspace({
  investigation,
  tab,
  readOnlyDemo,
  busy,
  replayEligibility,
  checkpoints,
  verificationAudit,
  adapter,
  setAdapter,
  suiteId,
  setSuiteId,
  checkpointId,
  setCheckpointId,
  patch,
}: {
  investigation: Investigation;
  tab: string;
  readOnlyDemo: boolean;
  busy: boolean;
  replayEligibility: { verdict?: string; note?: string } | null;
  checkpoints: Array<{ checkpoint_id: string; status: string; advertised_restorable: boolean }>;
  verificationAudit: { classification: string; current?: VerificationRecord } | null;
  adapter: string;
  setAdapter: (v: string) => void;
  suiteId: string;
  setSuiteId: (v: string) => void;
  checkpointId: string;
  setCheckpointId: (v: string) => void;
  patch: (action: string, extra?: Record<string, unknown>) => Promise<void>;
}) {
  const exp = latestExperiment(investigation);
  const traceOnly = replayEligibility?.verdict === "NOT_REPLAYABLE";
  const lastVerification = investigation.verificationRecords.at(-1);

  return (
    <section className="os-panel" data-testid="experiment-workspace">
      <p className="os-muted">
        Baseline {investigation.baselineRunId} · mode {exp?.mode ?? "none"} · lifecycle {exp?.status ?? "no experiment"} ·
        adapter {exp?.specification.runtimeAdapterId ?? "unspecified"}
      </p>
      {tab === "experiments" ? (
        <>
          <h2 className="os-h2">Candidate / fork</h2>
          {traceOnly ? <p className="os-muted">Trace-only evidence. Host replay and checkpoint fork are not offered as available.</p> : null}
          {exp ? (
            <ul>
              <li>Experiment {exp.id} ({exp.status})</li>
              <li>Candidate {exp.candidateRunId ?? "awaiting host evidence"}</li>
              <li>Mutations: {exp.specification.mutations.map((m) => m.mutation_id).join(", ") || "none"}</li>
              {exp.hostCommand ? <li className="os-mono" data-testid="host-command">{exp.hostCommand}</li> : null}
            </ul>
          ) : <EmptyState title="No experiment" body="Create a controlled experiment from this baseline." />}
          {!readOnlyDemo && !traceOnly ? (
            <div>
              <label>Adapter module <input value={adapter} onChange={(e) => setAdapter(e.target.value)} /></label>
              <label>Checkpoint
                <select value={checkpointId} onChange={(e) => setCheckpointId(e.target.value)}>
                  {checkpoints.map((c) => (
                    <option key={c.checkpoint_id} value={c.checkpoint_id}>{c.checkpoint_id} ({c.status})</option>
                  ))}
                </select>
              </label>
              <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("create_experiment", {
                mode: "controlled_checkpoint_fork",
                checkpointId,
                runtimeAdapterId: adapter,
                evaluationSuiteId: suiteId,
                mutations: [
                  { mutation_id: "mut_policy_v2_impact", mutation_type: "state_patch", target_identifier: "/config/triage_policy/consider_customer_impact", description: "Consider customer impact", mutated_value: true },
                  { mutation_id: "mut_policy_v2_version", mutation_type: "state_patch", target_identifier: "/config/triage_policy/version", description: "Policy v2", mutated_value: "v2" },
                ],
              })}>Create host-fork experiment</button>
              {exp?.hostCorrelation ? <p className="os-mono os-muted">Host correlation nonce {exp.hostCorrelation.nonce}</p> : null}
              <AttachForm label="Associate candidate run id" action={(value) => void patch("associate_candidate", {
                experimentId: exp?.id,
                candidateRunId: value,
                correlationNonce: exp?.hostCorrelation?.nonce,
              })} />
            </div>
          ) : null}
          {!readOnlyDemo && traceOnly ? (
            <button className="os-link" type="button" disabled={busy} onClick={() => void patch("create_experiment", { mode: "independently_captured_candidate" })}>
              Create imported-candidate experiment
            </button>
          ) : null}
        </>
      ) : null}
      {tab === "replay" ? (
        <>
          <h2 className="os-h2">Replay</h2>
          <p>Eligibility: {replayEligibility?.verdict ?? "unknown"}</p>
          <p className="os-muted">{replayEligibility?.note}</p>
          {exp?.hostCommand ? <pre data-testid="host-replay-command">{exp.hostCommand}</pre> : null}
          {exp?.replayId ? <p>Replay evidence {exp.replayId}</p> : <p>No replay result attached. Partial replay is never labeled fully verified.</p>}
          {!readOnlyDemo && exp && exp.mode === "recorded_offline_replay" ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("offline_replay", { experimentId: exp.id })}>Run recorded playback</button>
          ) : null}
          {!readOnlyDemo && !exp ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("create_experiment", {
              mode: traceOnly ? "imported_candidate" : "strict_host_replay",
              runtimeAdapterId: adapter,
            })}>Create replay experiment</button>
          ) : null}
        </>
      ) : null}
      {tab === "compare" ? (
        <>
          <h2 className="os-h2">Compare</h2>
          <p>Comparison {exp?.comparisonRef ?? (investigation.comparisonRefs.join(", ") || "none")}</p>
          <p className="os-muted">First divergence is a difference, not a root-cause or improvement proof.</p>
          {exp?.candidateRunId ? (
            <p>
              <Link className="os-link" href={`/dashboard/runs/compare?baseline=${investigation.baselineRunId}&candidate=${exp.candidateRunId}`}>Open side-by-side comparison</Link>
            </p>
          ) : <EmptyState title="No candidate" body="Associate a candidate before comparing." />}
          {!readOnlyDemo && exp?.candidateRunId ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("compare_experiment", { experimentId: exp.id })}>Generate comparison</button>
          ) : null}
        </>
      ) : null}
      {tab === "evaluate" ? (
        <>
          <h2 className="os-h2">Evaluate</h2>
          <label>Suite id <input value={suiteId} onChange={(e) => setSuiteId(e.target.value)} /></label>
          <p>Evaluation refs: {(exp?.evaluationRefs.length ? exp.evaluationRefs : investigation.evaluationRefs).join(", ") || "none"}</p>
          {!readOnlyDemo && exp?.candidateRunId ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("evaluate_experiment", { experimentId: exp.id, evaluationSuiteId: suiteId, evaluationSuiteVersion: 1 })}>Evaluate baseline and candidate</button>
          ) : null}
        </>
      ) : null}
      {tab === "verify" ? (
        <>
          <h2 className="os-h2">Verify</h2>
          <p>Comparisons: {investigation.comparisonRefs.join(", ") || "none"}</p>
          <p>Evaluations: {investigation.evaluationRefs.join(", ") || "none"}</p>
          <p>Regressions: {investigation.regressionRefs.join(", ") || "none"}</p>
          <p data-testid="verification-audit">Audit: {verificationAudit?.classification ?? "n/a"}</p>
          {lastVerification ? (
            <>
              <p data-testid="verification-decision">{lastVerification.decision} ({lastVerification.id})</p>
              {lastVerification.uncertainty ? <p className="os-muted">{lastVerification.uncertainty}</p> : null}
            </>
          ) : null}
          {investigation.resolution ? (
            <p data-testid="resolution-kind">
              {investigation.resolution.kind === "verified_improvement" ? "Verified improvement" : `Manual / ${investigation.resolution.kind}`}
              {" "}({investigation.resolution.verificationStatus})
            </p>
          ) : null}
          {!readOnlyDemo && exp ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("verify_experiment", { experimentId: exp.id })}>Derive verification</button>
          ) : null}
          {!readOnlyDemo && !investigation.resolution ? (
            <button className="os-connect-btn" type="button" disabled={busy} onClick={() => void patch("resolve", {
              resolutionKind: lastVerification?.decision === "VERIFIED_IMPROVEMENT" ? "verified_improvement" : "manual",
              summary: lastVerification?.decision === "VERIFIED_IMPROVEMENT"
                ? "Resolved from authoritative verification evidence."
                : "Closed without a verified behavioral improvement.",
              experimentId: exp?.id,
            })}>{lastVerification?.decision === "VERIFIED_IMPROVEMENT" ? "Resolve as verified improvement" : "Resolve manually (not verified)"}</button>
          ) : null}
        </>
      ) : null}
    </section>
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
