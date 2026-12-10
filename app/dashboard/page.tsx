"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState } from "@/components/os/EmptyState";
import { OverviewLiveRuns } from "@/components/dashboard/OverviewLiveRuns";
import { WorkspaceHeader } from "@/components/os/WorkspaceHeader";
import { useDashboardAuth } from "@/lib/auth/dashboardAuthContext";
import { mergeAuthHeaders } from "@/lib/auth/internalKey";
import type { Project } from "@/lib/projects/projectTypes";
import type { RunSummary } from "@/lib/runs/runTypes";
import type { RunComparison } from "@/lib/core/contracts/comparison";

export default function DashboardPage() {
  const { onUnauthorized } = useDashboardAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [comparisons, setComparisons] = useState<RunComparison[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const headers = mergeAuthHeaders();
        const [projectsRes, runsRes, compareRes] = await Promise.all([
          fetch("/api/projects", { headers }),
          fetch("/api/runs?limit=40", { headers }),
          fetch("/api/runs/compare", { headers }),
        ]);
        if (projectsRes.status === 401 || runsRes.status === 401) {
          onUnauthorized("Access key expired or invalid. Please unlock again.");
          return;
        }
        if (!projectsRes.ok || !runsRes.ok) {
          setError("Could not load workspace evidence.");
          return;
        }
        const projectData = (await projectsRes.json()) as { projects?: Project[] };
        const runData = (await runsRes.json()) as { runs?: RunSummary[] };
        const compareData = compareRes.ok ? ((await compareRes.json()) as { comparisons?: RunComparison[] }) : { comparisons: [] };
        if (cancelled) return;
        setProjects(projectData.projects ?? []);
        setRuns(runData.runs ?? []);
        setComparisons(compareData.comparisons ?? []);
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

  const investigations = runs.filter((run) => run.status === "failed" || run.status === "degraded" || run.evals_failed > 0);
  const replayable = runs.filter((run) => run.model_calls_count > 0 || run.tool_calls_count > 0);
  const verified = comparisons.filter((item) => item.verdict === "IMPROVED" && (item.relationship === "PARENT_CHILD" || item.relationship === "SIBLING_FORKS"));

  return (
    <div>
      <WorkspaceHeader
        title="Overview"
        description="Connect an agent, inspect executions, reproduce failures, and verify behavioral fixes. This workspace shows recorded evidence — not live system health."
        actions={
          <Link href="/dashboard/connect" className="os-connect-btn">
            Connect Agent
          </Link>
        }
      />

      {loading ? <div className="os-panel">Loading workspace…</div> : null}
      {error ? <ErrorState title="Workspace unavailable" body={error} /> : null}

      {!loading && !error ? (
        <div className="os-grid os-grid-2">
          <section className="os-panel">
            <h2 className="os-h2">Connected agents</h2>
            {projects.length === 0 ? (
              <EmptyState
                title="No agents registered"
                body="Projects are the existing agent identity. Connect via the TypeScript SDK, Python SDK, or REST ingest."
                action={
                  <Link href="/dashboard/connect" className="os-link">
                    Open Connect Agent
                  </Link>
                }
              />
            ) : (
              <table className="os-table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Integration</th>
                    <th>Last execution</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {projects.map((project) => (
                    <tr key={project.id}>
                      <td>
                        <Link className="os-link" href={`/dashboard/runs?projectId=${encodeURIComponent(project.id)}`}>
                          {project.name}
                        </Link>
                        <div className="os-mono os-muted">{project.id}</div>
                      </td>
                      <td>{[project.language, project.framework].filter(Boolean).join(" / ") || "unspecified"}</td>
                      <td>{project.stats.lastRunAt ? new Date(project.stats.lastRunAt).toLocaleString() : "None"}</td>
                      <td>{project.status.replace(/_/g, " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="os-panel">
            <h2 className="os-h2">Needs investigation</h2>
            {investigations.length === 0 ? (
              <EmptyState title="No failed or degraded runs in the current window" body="Open an execution and create a persistent investigation. Successful but suspicious runs can be investigated too." />
            ) : (
              <ul>
                {investigations.slice(0, 8).map((run) => (
                  <li key={run.run_id} style={{ marginBottom: 8 }}>
                    <Link className="os-link" href={`/dashboard/runs/${run.run_id}`}>
                      Investigate {run.project_name} · {run.status}
                    </Link>
                    <div className="os-muted">{run.summary}</div>
                  </li>
                ))}
              </ul>
            )}
            <Link className="os-link" href="/dashboard/investigations">
              Resume investigations
            </Link>
          </section>

          <section className="os-panel">
            <h2 className="os-h2">Recent executions</h2>
            {runs.length === 0 ? (
              <EmptyState title="No executions" body="Recorded runs appear after an instrumented agent emits lifecycle events." />
            ) : (
              <table className="os-table">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Agent</th>
                    <th>Status</th>
                    <th>Evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.slice(0, 10).map((run) => (
                    <tr key={run.run_id}>
                      <td>
                        <Link className="os-link os-mono" href={`/dashboard/runs/${run.run_id}`}>
                          {run.run_id}
                        </Link>
                      </td>
                      <td>{run.project_name}</td>
                      <td>{run.status}</td>
                      <td>
                        {run.tool_calls_count} tools · {run.model_calls_count} models
                        {run.evals_failed > 0 ? ` · ${run.evals_failed} eval fail` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="os-muted" style={{ marginTop: 8 }}>
              {replayable.length} of {runs.length} listed runs have model or tool evidence. Replay still requires a host adapter; the server does not re-execute arbitrary agents.
            </p>
          </section>

          <section className="os-panel">
            <h2 className="os-h2">Verified improvements</h2>
            {verified.length === 0 ? (
              <EmptyState
                title="No evidence-backed improvement claims in store"
                body="A successful run is not a verified improvement. Claims require a saved comparison with a parent/child or fork relationship and an IMPROVED verdict. The stricter IMPROVEMENT_VERIFIED gate still lives on the compare workflow."
              />
            ) : (
              <ul>
                {verified.slice(0, 6).map((item) => (
                  <li key={item.comparison_id}>
                    <Link className="os-link" href={`/dashboard/runs/compare?comparisonId=${encodeURIComponent(item.comparison_id)}`}>
                      {item.baseline_run_id} → {item.candidate_run_id}
                    </Link>
                    <span className="os-muted"> · {item.verdict}</span>
                  </li>
                ))}
              </ul>
            )}
            {comparisons.length > 0 ? (
              <p className="os-muted" style={{ marginTop: 8 }}>
                {comparisons.length} saved comparison{comparisons.length === 1 ? "" : "s"} available in Replay Lab.
              </p>
            ) : null}
          </section>
        </div>
      ) : null}

      <section className="os-panel" style={{ marginTop: 16 }}>
        <h2 className="os-h2">Live proof runs</h2>
        <OverviewLiveRuns />
      </section>

      <section className="os-panel" style={{ marginTop: 16 }} aria-label="Dashboard navigation">
        <h2 className="os-h2">Developer tools</h2>
        <p className="os-muted">Secondary surfaces. They are not the primary debugging loop.</p>
        <div className="os-grid os-grid-2" style={{ marginTop: 10 }}>
          <Link href="/dashboard/runs">Live Proof Runs</Link>
          <Link href="/dashboard/scanner">Static Repository Intelligence</Link>
          <Link href="/dashboard/workflows">Workflow Registry</Link>
          <Link href="/dashboard/reports">Saved Proof Reports</Link>
        </div>
      </section>
    </div>
  );
}
