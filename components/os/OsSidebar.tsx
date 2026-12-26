"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeNavId, visibleNav, type OsNavItem } from "@/lib/studio/navigation";
import { useWorkspace } from "@/components/os/WorkspaceProvider";
import type { Project } from "@/lib/projects/projectTypes";

export function OsSidebar({
  readOnlyDemo,
  projects,
}: {
  readOnlyDemo: boolean;
  projects: Project[];
}) {
  const pathname = usePathname() ?? "/dashboard";
  const active = activeNavId(pathname);
  const { sidebarCollapsed } = useWorkspace();
  const primary = visibleNav(readOnlyDemo).filter((item) => item.group === "primary");
  const tools = visibleNav(readOnlyDemo).filter((item) => item.group === "tools");

  return (
    <aside className={`os-sidebar${sidebarCollapsed ? " is-collapsed" : ""}`} aria-label="Workspace sidebar">
      <p className="os-nav-label">{sidebarCollapsed ? "Nav" : "Workspace"}</p>
      <nav aria-label="Workspace navigation">
        {primary.map((item) => (
          <NavLink key={item.id} item={item} active={active === item.id} collapsed={sidebarCollapsed} />
        ))}
      </nav>
      {!sidebarCollapsed ? (
        <>
          <p className="os-nav-label">Connected agents</p>
          {projects.length === 0 ? (
            <p className="os-muted" style={{ padding: "0 10px", fontSize: 12 }}>
              None registered
            </p>
          ) : (
            <ul className="os-agent-list">
              {projects.slice(0, 8).map((project) => (
                <li key={project.id}>
                  <Link href={`/dashboard/runs?projectId=${encodeURIComponent(project.id)}`}>
                    <span>{project.name}</span>
                    <span className="os-mono os-muted">{project.language ?? project.status}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {tools.length > 0 ? (
            <>
              <p className="os-nav-label">Developer tools</p>
              <nav aria-label="Developer tools">
                {tools.map((item) => (
                  <NavLink key={item.id} item={item} active={active === item.id} collapsed={false} />
                ))}
              </nav>
            </>
          ) : null}
        </>
      ) : null}
    </aside>
  );
}

function NavLink({ item, active, collapsed }: { item: OsNavItem; active: boolean; collapsed: boolean }) {
  return (
    <Link
      href={item.href}
      className={`os-nav-link${active ? " is-active" : ""}`}
      aria-current={active ? "page" : undefined}
      title={item.label}
    >
      {collapsed ? item.label.slice(0, 2) : item.label}
      {!collapsed && item.availability !== "available" ? (
        <span className="os-nav-flag">{item.availability === "planned" ? "planned" : "partial"}</span>
      ) : null}
    </Link>
  );
}
