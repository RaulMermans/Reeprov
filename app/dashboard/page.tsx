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
import type { Investigation } from "@/lib/core/contracts/investigation";

export default function DashboardPage() {
  const { onUnauthorized } = useDashboardAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [comparisons, setComparisons] = useState<RunComparison[]>([]);
  const [cases, setCases] = useState<Investigation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const headers = mergeAuthHeaders();
        const [projectsRes, runsRes, compareRes, invRes] = await Promise.all([
          fetch("/api/projects", { headers }),
          fetch("/api/runs?limit=40", { headers }),
          fetch("/api/runs/compare", { headers }),
          fetch("/api/investigations", { headers }),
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
        const invData = invRes.ok ? ((await invRes.json()) as { investigations?: Investigation[] }) : { investigations: [] };
        if (cancelled) return;
        setProjects(projectData.projects ?? []);
        setRuns(runData.runs ?? []);
        setComparisons(compareData.comparisons ?? []);
        setCases(invData.investigations ?? []);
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

  const failedRuns = runs.filter((run) => run.status === "failed" || run.status === "degraded" || run.evals_failed > 0);
  const replayable = runs.filter((run) => run.model_calls_count > 0 || run.tool_calls_count > 0);
  const activeCases = cases.filter((item) => item.status !== "resolved" && item.status !== "archived");
  const awaitingHost = cases.flatMap((item) => item.workflowExperiments.filter((exp) => exp.status === "awaiting_host" || exp.status === "awaiting_evidence"));
  const verifiedDecisions = cases.flatMap((item) => item.verificationRecords.filter((rec) => rec.decision === "VERIFIED_IMPROVEMENT"));
  const emptyWorkspace = projects.length === 0 && runs.length === 0;

  return (
    <div>
      <WorkspaceHeader
        title="Overview"
        description="Connect an agent, inspect executions, reproduce failures, and verify behavioral fixes. This workspace shows recorded evidence — not live system health."
        actions={
          emptyWorkspace || failedRuns.length === 0 ? (
            <Link href="/dashboard/connect" className="os-connect-btn">
              Connect Agent
            </Link>
          ) : (
            <Link href="/dashboard/investigations" className="os-connect-btn">
              Investigate failures
            </Link>
          )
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
            <h2 className="os-h2">Investigations</h2>
            {activeCases.length === 0 && failedRuns.length === 0 ? (
              <EmptyState title="No active investigations" body="Open an execution and create a persistent investigation. Failed runs are a starting point, not the only valid cases." />
            ) : (
              <ul>
                {activeCases.slice(0, 6).map((item) => (
                  <li key={item.id} style={{ marginBottom: 8 }}>
                    <Link className="os-link" href={`/dashboard/investigations/${item.id}`}>
                      {item.title}
                    </Link>
                    <div className="os-muted">{item.status} · baseline {item.baselineRunId}</div>
                  </li>
                ))}
                {failedRuns.slice(0, 4).map((run) => (
                  <li key={run.run_id} style={{ marginBottom: 8 }}>
                    <Link className="os-link" href={`/dashboard/runs/${run.run_id}`}>
                      Failed execution {run.project_name} · {run.status}
                    </Link>
                    <div className="os-muted">{run.summary}</div>
                  </li>
                ))}
              </ul>
            )}
            {awaitingHost.length > 0 ? (
              <p className="os-muted">{awaitingHost.length} experiment{awaitingHost.length === 1 ? "" : "s"} waiting for host evidence.</p>
            ) : null}
            {verifiedDecisions.length > 0 ? (
              <p className="os-muted">{verifiedDecisions.length} scoped verified improvement{verifiedDecisions.length === 1 ? "" : "s"} (not universal agent correctness).</p>
            ) : null}
            <Link className="os-link" href="/dashboard/investigations">
              Open investigations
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
            {verifiedDecisions.length === 0 && comparisons.filter((item) => item.verdict === "IMPROVED").length === 0 ? (
              <EmptyState
                title="No evidence-backed improvement claims in store"
                body="A successful run is not a verified improvement. Claims require a saved comparison with a parent/child or fork relationship and an IMPROVED verdict. The stricter IMPROVEMENT_VERIFIED gate still lives on the compare workflow."
              />
            ) : (
              <ul>
                {verifiedDecisions.slice(0, 6).map((item) => (
                  <li key={item.id}>
                    <Link className="os-link" href={`/dashboard/investigations/${item.investigationId}`}>
                      {item.baselineRunId} → {item.candidateRunId ?? "candidate"}
                    </Link>
                    <span className="os-muted"> · {item.decision}</span>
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
