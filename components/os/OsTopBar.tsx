"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { breadcrumbsFor, CONNECT_HREF } from "@/lib/studio/navigation";
import { useWorkspace } from "@/components/os/WorkspaceProvider";

export function OsTopBar({
  readOnlyDemo,
  onLock,
  contextLabel,
}: {
  readOnlyDemo: boolean;
  onLock?: () => void;
  contextLabel: string;
}) {
  const pathname = usePathname() ?? "/dashboard";
  const crumbs = breadcrumbsFor(pathname);
  const { setPaletteOpen, setSidebarCollapsed, sidebarCollapsed } = useWorkspace();

  return (
    <header className="os-topbar">
      <div className="os-topbar-left">
        <button
          type="button"
          className="os-icon-btn"
          aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
        >
          ☰
        </button>
        <Link href="/dashboard" className="os-brand">
          <img src="/reeprov-icon.png" alt="" width={18} height={18} className="os-brand-icon" />
          <span>REEPROV</span>
        </Link>
        <span className="os-context">{contextLabel}</span>
        <nav className="os-crumbs" aria-label="Breadcrumb">
          {crumbs.map((crumb, index) => (
            <span key={`${crumb.href}-${index}`}>
              {index > 0 ? <span className="os-crumb-sep">/</span> : null}
              <Link href={crumb.href}>{crumb.label}</Link>
            </span>
          ))}
        </nav>
      </div>
      <div className="os-topbar-right">
        <button type="button" className="os-search-btn" aria-label="Search" onClick={() => setPaletteOpen(true)}>
          Search
          <kbd>⌘K</kbd>
        </button>
        <Link href={CONNECT_HREF} className="os-connect-btn">
          Connect Agent
        </Link>
        <span className="os-mode-pill">{readOnlyDemo ? "Public demo" : "Studio"}</span>
        {onLock ? (
          <button type="button" className="os-ghost-btn" onClick={onLock}>
            Lock dashboard
          </button>
        ) : null}
      </div>
    </header>
  );
}
