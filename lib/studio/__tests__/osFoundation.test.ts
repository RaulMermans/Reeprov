import { describe, expect, it } from "vitest";
import { activeNavId, breadcrumbsFor, commandDestinations, pathMatchesItem, visibleNav, OS_NAV } from "../navigation";
import { capabilitiesFromReadiness } from "../capabilityProfile";
import { CONNECT_METHODS, connectMethodById, supportLabel } from "../connectMethods";
import { parseTheme } from "../theme";
import { clampInspectorWidth, parseInspectorWidth } from "../workspaceState";
import type { CaptureReadinessReport } from "@/lib/projects/captureReadiness";

describe("OS navigation", () => {
  it("matches workspace domains and compare under Replay Lab", () => {
    expect(activeNavId("/dashboard")).toBe("overview");
    expect(activeNavId("/dashboard/projects")).toBe("agents");
    expect(activeNavId("/dashboard/agents")).toBe("agents");
    expect(activeNavId("/dashboard/runs")).toBe("executions");
    expect(activeNavId("/dashboard/runs/abc")).toBe("executions");
    expect(activeNavId("/dashboard/runs/compare")).toBe("replay");
    expect(activeNavId("/dashboard/connect")).toBe("agents");
  });

  it("hides settings from public demo nav", () => {
    expect(visibleNav(true).some((item) => item.id === "settings")).toBe(false);
    expect(visibleNav(true).some((item) => item.id === "overview")).toBe(true);
    expect(visibleNav(false).some((item) => item.id === "settings")).toBe(true);
  });

  it("builds breadcrumbs", () => {
    const crumbs = breadcrumbsFor("/dashboard/runs/demo_run_success_001");
    expect(crumbs[0]?.href).toBe("/dashboard");
    expect(crumbs.some((c) => c.href === "/dashboard/runs")).toBe(true);
  });

  it("exposes real command destinations including Connect Agent", () => {
    const dest = commandDestinations(true);
    expect(dest.some((d) => d.href === "/dashboard/connect")).toBe(true);
    expect(dest.some((d) => d.href === "/dashboard/settings")).toBe(false);
  });

  it("does not treat scanner as a prefix of dashboard", () => {
    const overview = OS_NAV.find((item) => item.id === "overview")!;
    expect(pathMatchesItem("/dashboard/scanner", overview)).toBe(false);
  });
});

describe("capability profile", () => {
  it("does not claim replay when no report exists", () => {
    const items = capabilitiesFromReadiness(null);
    expect(items.find((i) => i.id === "replay")?.state).toBe("unsupported");
    expect(items.find((i) => i.id === "restore")?.state).toBe("unsupported");
  });

  it("maps partial replay projection without calling it verified", () => {
    const report: CaptureReadinessReport = {
      overallScore: 40,
      rating: "INSUFFICIENT",
      dimensions: [
        { name: "Run Lifecycle", category: "RUN_LIFECYCLE", level: "COMPLETE", details: "ok", score: 10 },
        { name: "Evals", category: "EVALS", level: "ABSENT", details: "none", score: 0 },
      ],
      replayProjection: {
        projectedMode: "PARTIAL",
        isFullyReplayable: false,
        canForkFromCheckpoint: false,
        hasStateSnapshots: false,
        missingRequirements: ["boundaries"],
        explanation: "Partial capture.",
      },
      recommendations: [],
    };
    const items = capabilitiesFromReadiness(report);
    expect(items.find((i) => i.id === "replay")?.state).toBe("partial");
    expect(items.find((i) => i.id === "restore")?.state).toBe("unsupported");
    expect(items.find((i) => i.id === "observation")?.state).toBe("available");
  });
});

describe("connect methods", () => {
  it("documents actual SDK packages and never offers public credentials", () => {
    expect(connectMethodById("typescript")?.install).toContain("@reeprov/client");
    expect(connectMethodById("python")?.install).toContain("packages/client-python");
    expect(connectMethodById("rest")?.example).toContain("/api/runs/start");
    expect(CONNECT_METHODS.every((m) => m.publicLiveCredentials === false)).toBe(true);
    expect(supportLabel("planned")).toBe("Planned");
    expect(connectMethodById("python")?.availability).toBe("verified_generic_sdk");
    expect(connectMethodById("otlp")?.availability).toBe("verified_generic_sdk");
  });
});

describe("workspace presentation state", () => {
  it("defaults theme to dark", () => {
    expect(parseTheme(null)).toBe("dark");
    expect(parseTheme("light")).toBe("light");
  });

  it("clamps inspector width", () => {
    expect(clampInspectorWidth(100)).toBe(240);
    expect(clampInspectorWidth(900)).toBe(480);
    expect(parseInspectorWidth("abc")).toBe(320);
  });
});
