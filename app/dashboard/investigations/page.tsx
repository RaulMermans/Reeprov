"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState } from "@/components/os/EmptyState";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { mergeAuthHeaders } from "@/lib/auth/internalKey";
import type { RunSummary } from "@/lib/runs/runTypes";

export default function InvestigationsPage() {
  const { onUnauthorized } = useDashboardAuth();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/runs?limit=100", { headers: mergeAuthHeaders() });
        if (res.status === 401) {
          onUnauthorized("Access key expired or invalid. Please unlock again.");
          return;
        }
        if (!res.ok) {
          setError("Could not load executions.");
          return;
        }
        const data = (await res.json()) as { runs?: RunSummary[] };
        if (!cancelled) setRuns(data.runs ?? []);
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

  const candidates = runs.filter((run) => run.status === "failed" || run.status === "degraded" || run.evals_failed > 0);

  return (
    <div>
      <WorkspaceHeader
        title="Investigations"
        description="This sprint surfaces failed, degraded, or eval-failing executions as investigation candidates. Persistent investigation records are planned for a later sprint."
      />
      {loading ? <div className="os-panel">Loading…</div> : null}
      {error ? <ErrorState title="Could not load investigations" body={error} /> : null}
      {!loading && !error && candidates.length === 0 ? (
        <EmptyState title="No investigation candidates" body="No failed, degraded, or eval-failing runs are in the current store." />
      ) : null}
      {candidates.length > 0 ? (
        <table className="os-table">
          <thead>
            <tr>
              <th>Execution</th>
              <th>Agent</th>
              <th>Status</th>
              <th>Evals</th>
              <th>Open</th>
            </tr>
          </thead>
          <tbody>
            {candidates.map((run) => (
              <tr key={run.run_id}>
                <td className="os-mono">{run.run_id}</td>
                <td>{run.project_name}</td>
                <td>{run.status}</td>
                <td>
                  {run.evals_passed} passed / {run.evals_failed} failed
                </td>
                <td>
                  <Link className="os-link" href={`/dashboard/runs/${run.run_id}`}>
                    Execution canvas
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
