/**
 * Reeprov OS navigation. Domain routes and legacy aliases — not a second product graph.
 */

export type NavAvailability = "available" | "partial" | "planned";

export interface OsNavItem {
  id: string;
  label: string;
  href: string;
  /** Extra path prefixes that count as this domain. */
  aliases?: string[];
  match?: "exact" | "prefix";
  /** Paths under a prefix match that belong to another domain. */
  exclude?: string[];
  public: boolean;
  availability: NavAvailability;
  group: "primary" | "tools";
  description: string;
}

export const OS_NAV: OsNavItem[] = [
  {
    id: "overview",
    label: "Overview",
    href: "/dashboard",
    match: "exact",
    public: true,
    availability: "available",
    group: "primary",
    description: "Workspace summary and next debugging steps",
  },
  {
    id: "agents",
    label: "Agents",
    href: "/dashboard/agents",
    aliases: ["/dashboard/projects"],
    match: "prefix",
    public: true,
    availability: "available",
    group: "primary",
    description: "Connected agents and project integrations",
  },
  {
    id: "investigations",
    label: "Investigations",
    href: "/dashboard/investigations",
    match: "prefix",
    public: true,
    availability: "available",
    group: "primary",
    description: "Persistent investigation cases over canonical executions",
  },
  {
    id: "executions",
    label: "Executions",
    href: "/dashboard/runs",
    match: "prefix",
    exclude: ["/dashboard/runs/compare"],
    public: true,
    availability: "available",
    group: "primary",
    description: "Recorded runs and execution canvas",
  },
  {
    id: "replay",
    label: "Replay Lab",
    href: "/dashboard/replay",
    aliases: ["/dashboard/runs/compare"],
    match: "prefix",
    public: true,
    availability: "available",
    group: "primary",
    description: "Replay, fork, and comparison workflows",
  },
  {
    id: "evaluations",
    label: "Evaluations",
    href: "/dashboard/evals",
    match: "prefix",
    public: true,
    availability: "available",
    group: "primary",
    description: "Evaluation definitions, suites, and datasets",
  },
  {
    id: "regressions",
    label: "Regression Center",
    href: "/dashboard/regressions",
    match: "prefix",
    public: true,
    availability: "available",
    group: "primary",
    description: "Baselines, gates, and regression evidence",
  },
  {
    id: "settings",
    label: "Settings",
    href: "/dashboard/settings",
    match: "prefix",
    public: false,
    availability: "available",
    group: "primary",
    description: "Connections, privacy, and operating mode",
  },
  {
    id: "integrations",
    label: "Integrations",
    href: "/dashboard/integrations",
    match: "prefix",
    public: false,
    availability: "available",
    group: "tools",
    description: "Integration registry and workflow blueprints",
  },
  {
    id: "workflows",
    label: "Workflows",
    href: "/dashboard/workflows",
    match: "prefix",
    public: false,
    availability: "available",
    group: "tools",
    description: "Registered workflow specs",
  },
  {
    id: "scanner",
    label: "Repository Scanner",
    href: "/dashboard/scanner",
    match: "prefix",
    public: false,
    availability: "available",
    group: "tools",
    description: "Static repository intelligence",
  },
  {
    id: "reports",
    label: "Scan History",
    href: "/dashboard/reports",
    match: "prefix",
    public: false,
    availability: "available",
    group: "tools",
    description: "Saved scan reports",
  },
  {
    id: "campaigns",
    label: "Evaluation Campaigns",
    href: "/dashboard/campaigns",
    match: "prefix",
    public: false,
    availability: "available",
    group: "tools",
    description: "Arms, variables and repetitions over a recorded run",
  },
];

export const CONNECT_HREF = "/dashboard/connect";

export function pathMatchesItem(pathname: string, item: OsNavItem): boolean {
  const candidates = [item.href, ...(item.aliases ?? [])];
  for (const href of candidates) {
    if (item.exclude?.some((ex) => pathname === ex || pathname.startsWith(`${ex}/`))) {
      continue;
    }
    if (item.match === "exact") {
      if (pathname === href) return true;
    } else if (pathname === href || pathname.startsWith(`${href}/`)) {
      return true;
    }
  }
  return false;
}

export function activeNavId(pathname: string): string | null {
  const ranked = OS_NAV.filter((item) => pathMatchesItem(pathname, item));
  ranked.sort((a, b) => {
    const aLen = Math.max(a.href.length, ...(a.aliases ?? []).map((x) => x.length));
    const bLen = Math.max(b.href.length, ...(b.aliases ?? []).map((x) => x.length));
    return bLen - aLen;
  });
  if (pathname === CONNECT_HREF || pathname.startsWith(`${CONNECT_HREF}/`)) return "agents";
  return ranked[0]?.id ?? null;
}

export function breadcrumbsFor(pathname: string): Array<{ label: string; href: string }> {
  const crumbs: Array<{ label: string; href: string }> = [{ label: "Workspace", href: "/dashboard" }];
  if (pathname === "/dashboard") return crumbs;
  if (pathname === CONNECT_HREF || pathname.startsWith(`${CONNECT_HREF}/`)) {
    crumbs.push({ label: "Connect Agent", href: CONNECT_HREF });
    return crumbs;
  }
  const item = OS_NAV.find((entry) => pathMatchesItem(pathname, entry));
  if (item) crumbs.push({ label: item.label, href: item.href });
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "dashboard" && parts[1] === "runs" && parts[2] && parts[2] !== "compare") {
    crumbs.push({ label: parts[2], href: pathname });
  }
  if (parts[0] === "dashboard" && parts[1] === "investigations" && parts[2]) {
    crumbs.push({ label: parts[2], href: pathname });
  }
  return crumbs;
}

export function visibleNav(readOnlyDemo: boolean): OsNavItem[] {
  return OS_NAV.filter((item) => !readOnlyDemo || item.public);
}

export function commandDestinations(readOnlyDemo: boolean): Array<{
  id: string;
  label: string;
  href: string;
  keywords: string;
}> {
  const items = visibleNav(readOnlyDemo).map((item) => ({
    id: item.id,
    label: item.label,
    href: item.href,
    keywords: `${item.label} ${item.description} ${item.href}`.toLowerCase(),
  }));
  items.push({
    id: "connect",
    label: "Connect Agent",
    href: CONNECT_HREF,
    keywords: "connect agent sdk python typescript rest ingest onboard",
  });
  items.push({
    id: "create-investigation",
    label: "Create investigation",
    href: "/dashboard/investigations",
    keywords: "create investigation case resume search persistent",
  });
  items.push({
    id: "create-experiment",
    label: "Create investigation experiment",
    href: "/dashboard/investigations",
    keywords: "create experiment replay fork compare evaluate verify investigation",
  });
  return items;
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}
