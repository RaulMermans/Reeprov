"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { EmptyState, ErrorState } from "@/components/os/EmptyState";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { mergeAuthHeaders } from "@/lib/auth/internalKey";
import type { Investigation } from "@/lib/core/contracts/investigation";
import type { RunSummary } from "@/lib/runs/runTypes";

const STATUSES = ["all", "open", "investigating", "experimenting", "verifying", "resolved", "archived"] as const;

export default function InvestigationsPage() {
  const { onUnauthorized, readOnlyDemo } = useDashboardAuth();
  const [items, setItems] = useState<Investigation[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<string>("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const headers = mergeAuthHeaders();
        const [invRes, runRes] = await Promise.all([
          fetch("/api/investigations", { headers }),
          fetch("/api/runs?limit=100", { headers }),
        ]);
        if (invRes.status === 401 || runRes.status === 401) {
          onUnauthorized("Access key expired or invalid. Please unlock again.");
          return;
        }
        if (!invRes.ok) {
          setError("Could not load investigations.");
          return;
        }
        const invData = (await invRes.json()) as { investigations?: Investigation[] };
        const runData = runRes.ok ? ((await runRes.json()) as { runs?: RunSummary[] }) : { runs: [] };
        if (!cancelled) {
          setItems(invData.investigations ?? []);
          setRuns(runData.runs ?? []);
        }
      } catch {
        if (!cancelled) setError("Could not connect to Reeprov.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return items.filter((item) => {
      if (status !== "all" && item.status !== status) return false;
      if (!query) return true;
      return item.title.toLowerCase().includes(query)
        || item.baselineRunId.toLowerCase().includes(query)
        || item.projectId.toLowerCase().includes(query);
    });
  }, [items, status, q]);

  const candidates = runs.filter((run) =>
    !items.some((inv) => inv.baselineRunId === run.run_id)
    && (run.status === "failed" || run.status === "degraded" || run.evals_failed > 0),
  );

  return (
    <div>
      <WorkspaceHeader
        title="Investigations"
        description="Persistent cases over canonical executions. Hypotheses are user-authored; verification comes only from existing comparison and evaluation evidence."
      />
      {loading ? <div className="os-panel">Loading…</div> : null}
      {error ? <ErrorState title="Could not load investigations" body={error} /> : null}
      {!loading && !error ? (
        <>
          <div className="os-panel" style={{ marginBottom: 16, display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label>
              Status{" "}
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label>
              Search{" "}
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="title, run, project" />
            </label>
          </div>
          {filtered.length === 0 ? (
            <EmptyState title="No investigations" body="Create a case from an execution. Failed runs below are candidates, not cases." />
          ) : (
            <table className="os-table" data-testid="investigation-list">
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Status</th>
                  <th>Project</th>
                  <th>Baseline</th>
                  <th>Verification</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((inv) => (
                  <tr key={inv.id}>
                    <td>
                      <Link className="os-link" href={`/dashboard/investigations/${inv.id}`}>{inv.title}</Link>
                      {inv.fixture ? <div className="os-muted">Labeled fixture</div> : null}
                    </td>
                    <td>{inv.status}</td>
                    <td className="os-mono">{inv.projectId}</td>
                    <td className="os-mono">{inv.baselineRunId}</td>
                    <td>{inv.resolution?.verificationStatus ?? "unverified"}</td>
                    <td>{new Date(inv.updatedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {candidates.length > 0 && !readOnlyDemo ? (
            <section className="os-panel" style={{ marginTop: 24 }}>
              <h2 className="os-h2">Unopened failure candidates</h2>
              <ul>
                {candidates.slice(0, 12).map((run) => (
                  <li key={run.run_id}>
                    <Link className="os-link" href={`/dashboard/runs/${run.run_id}`}>{run.project_name} · {run.status}</Link>
                    <span className="os-muted"> — open the execution to start an investigation</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
