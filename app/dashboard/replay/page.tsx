"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState } from "@/components/os/EmptyState";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { mergeAuthHeaders } from "@/lib/auth/internalKey";
import type { RunComparison } from "@/lib/core/contracts/comparison";

export default function ReplayLabPage() {
  const { onUnauthorized, readOnlyDemo } = useDashboardAuth();
  const [comparisons, setComparisons] = useState<RunComparison[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/runs/compare", { headers: mergeAuthHeaders() });
        if (res.status === 401) {
          onUnauthorized("Access key expired or invalid. Please unlock again.");
          return;
        }
        if (!res.ok) {
          setError("Could not load saved comparisons.");
          return;
        }
        const data = (await res.json()) as { comparisons?: RunComparison[] };
        if (!cancelled) setComparisons(data.comparisons ?? []);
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

  return (
    <div>
      <WorkspaceHeader
        title="Replay Lab"
        description="Replay and fork are not executed by this server for arbitrary external agents. Recorded evidence can be inspected here; host re-execution uses the developer-side CLI."
        actions={
          <Link href="/dashboard/runs/compare" className="os-link">
            Open comparison workspace
          </Link>
        }
      />

      <div className="os-grid os-grid-2">
        <section className="os-panel">
          <h2 className="os-h2">What this Studio can do</h2>
          <ul>
            <li>Inspect recorded executions and checkpoints.</li>
            <li>Open saved run comparisons and first-divergence evidence.</li>
            <li>Store uploaded host-replay and host-fork results after validation.</li>
          </ul>
        </section>
        <section className="os-panel">
          <h2 className="os-h2">Host adapter prerequisite</h2>
          <p>
            Compatible TypeScript host adapters run on the developer machine:
          </p>
          <pre className="os-mono" style={{ whiteSpace: "pre-wrap" }}>
{`npx reeprov host-replay --server <url> --run <id> --adapter ./adapter.mjs --upload
npx reeprov host-fork --server <url> --run <id> --checkpoint <id> --adapter ./adapter.mjs --mutations ./mutations.json --upload`}
          </pre>
          <p className="os-muted">
            Python agents can capture and register checkpoints; Python host replay returns UNSUPPORTED_HOST_LANGUAGE.
            {readOnlyDemo ? " Public demo cannot run these commands against this hosted instance." : ""}
          </p>
        </section>
      </div>

      <section className="os-panel" style={{ marginTop: 12 }}>
        <h2 className="os-h2">Saved comparisons</h2>
        {loading ? <p className="os-muted">Loading…</p> : null}
        {error ? <ErrorState title="Comparisons unavailable" body={error} /> : null}
        {!loading && !error && comparisons.length === 0 ? (
          <EmptyState title="No saved comparisons" body="Create a comparison from two recorded run IDs in the comparison workspace." />
        ) : null}
        {comparisons.length > 0 ? (
          <table className="os-table">
            <thead>
              <tr>
                <th>Comparison</th>
                <th>Relationship</th>
                <th>Verdict</th>
                <th>First divergence</th>
              </tr>
            </thead>
            <tbody>
              {comparisons.map((item) => (
                <tr key={item.comparison_id}>
                  <td>
                    <Link
                      className="os-link"
                      href={`/dashboard/runs/compare?comparisonId=${encodeURIComponent(item.comparison_id)}`}
                    >
                      {item.baseline_run_id} → {item.candidate_run_id}
                    </Link>
                  </td>
                  <td>{item.relationship}</td>
                  <td>{item.verdict}</td>
                  <td>{item.first_structural_divergence?.description ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </div>
  );
}
