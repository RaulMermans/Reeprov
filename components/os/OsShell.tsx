"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { CommandPalette } from "@/components/os/CommandPalette";
import { OsInspector } from "@/components/os/OsInspector";
import { OsSidebar } from "@/components/os/OsSidebar";
import { OsStatusBar } from "@/components/os/OsStatusBar";
import { OsTopBar } from "@/components/os/OsTopBar";
import { useWorkspace } from "@/components/os/WorkspaceProvider";
import type { Project } from "@/lib/projects/projectTypes";
import type { InspectorSelection } from "@/lib/studio/workspaceState";

export function OsShell({
  children,
  readOnlyDemo,
  operatingMode,
  onLock,
}: {
  children: React.ReactNode;
  readOnlyDemo: boolean;
  operatingMode: string;
  onLock?: () => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const pathname = usePathname() ?? "/dashboard";
  const { setSelection } = useWorkspace();

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/projects");
        if (!res.ok) return;
        const data = (await res.json()) as { projects?: Project[] };
        if (!cancelled) setProjects(data.projects ?? []);
      } catch {
        // sidebar stays empty
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const runMatch = /^\/dashboard\/runs\/([^/]+)$/.exec(pathname);
    if (!runMatch || runMatch[1] === "compare") {
      setSelection(null);
      return;
    }
    const runId = runMatch[1];
    let cancelled = false;
    async function loadRun() {
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
        if (!res.ok) {
          if (!cancelled) {
            setSelection({
              title: "Execution",
              subtitle: runId,
              fields: [{ label: "Run ID", value: runId, mono: true }],
              warnings: res.status === 404 ? ["This execution is not available in the current store."] : ["Could not load execution metadata."],
            });
          }
          return;
        }
        const data = (await res.json()) as {
          runRecord?: { run_id?: string; status?: string; project_id?: string; project_name?: string; workflow_id?: string; summary?: string };
        };
        const run = data.runRecord ?? {};
        if (cancelled) return;
        const selection: InspectorSelection = {
          title: run.project_name || "Execution",
          subtitle: run.summary,
          fields: [
            { label: "Run ID", value: run.run_id ?? runId, mono: true },
            { label: "Status", value: run.status ?? "unknown" },
            { label: "Agent / project", value: run.project_id ?? "—" , mono: true },
            { label: "Workflow", value: run.workflow_id ?? "—" , mono: true },
          ],
          warnings: ["Graph node details remain in the execution canvas. This inspector shows run metadata only."],
        };
        setSelection(selection);
      } catch {
        if (!cancelled) {
          setSelection({
            title: "Execution",
            fields: [{ label: "Run ID", value: runId, mono: true }],
            warnings: ["Could not reach the runs API."],
          });
        }
      }
    }
    void loadRun();
    return () => {
      cancelled = true;
    };
  }, [pathname, setSelection]);

  const contextLabel = projects[0]?.name ?? "Reeprov OS";

  return (
    <div className="os-root" data-testid="os-shell">
      <a className="os-skip-link" href="#os-main">
        Skip to workspace
      </a>
      {readOnlyDemo ? (
        <div className="os-demo-banner">
          <strong>Public demonstration · read only.</strong> Synthetic evidence only. Ingestion, replay against external hosts, and mutations are disabled.
        </div>
      ) : null}
      <OsTopBar readOnlyDemo={readOnlyDemo} onLock={onLock} contextLabel={contextLabel} />
      <div className="os-body">
        <OsSidebar readOnlyDemo={readOnlyDemo} projects={projects} />
        <main id="os-main" className="os-main os-legacy-page" tabIndex={-1}>
          {children}
        </main>
        <OsInspector />
      </div>
      <OsStatusBar operatingMode={operatingMode} readOnlyDemo={readOnlyDemo} />
      <CommandPalette readOnlyDemo={readOnlyDemo} />
    </div>
  );
}
