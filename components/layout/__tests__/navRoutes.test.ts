/**
 * Navigation routes smoke test.
 *
 * Verifies that the expected navigation routes are present without requiring
 * a browser/jsdom environment. Reads the NavBar source directly rather than
 * rendering because this project does not have @testing-library/react set up.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OS_NAV } from "@/lib/studio/navigation";

const root = path.resolve(fileURLToPath(import.meta.url), "../../../../");
const navBarSrc = readFileSync(path.join(root, "components/layout/NavBar.tsx"), "utf8");
const osTopBarSrc = readFileSync(path.join(root, "components/os/OsTopBar.tsx"), "utf8");
const scannerPageSrc = readFileSync(path.join(root, "app/dashboard/scanner/page.tsx"), "utf8");
const dashboardPageSrc = readFileSync(path.join(root, "app/dashboard/page.tsx"), "utf8");
const runsPageSrc = readFileSync(path.join(root, "app/dashboard/runs/page.tsx"), "utf8");

describe("NavBar routes", () => {
  it("includes an Overview link to /dashboard", () => {
    expect(OS_NAV.some((item) => item.href === "/dashboard" && item.label === "Overview")).toBe(true);
  });

  it("includes a Runs link to /dashboard/runs", () => {
    expect(navBarSrc).toContain('href: "/dashboard/runs"');
    expect(OS_NAV.some((item) => item.href === "/dashboard/runs")).toBe(true);
  });

  it("includes a Workflows link to /dashboard/workflows", () => {
    expect(OS_NAV.some((item) => item.href === "/dashboard/workflows" && item.label === "Workflows")).toBe(true);
  });

  it("includes a Repository Scanner link to /dashboard/scanner", () => {
    expect(OS_NAV.some((item) => item.href === "/dashboard/scanner" && item.label === "Repository Scanner")).toBe(true);
  });

  it("includes a Scan History link to /dashboard/reports", () => {
    expect(OS_NAV.some((item) => item.href === "/dashboard/reports" && item.label === "Scan History")).toBe(true);
  });

  it("uses sticky positioning", () => {
    expect(navBarSrc).toContain("sticky");
  });

  it("NavBar accepts onLock prop", () => {
    expect(navBarSrc).toContain("onLock");
  });

  it("NavBar has Lock dashboard button", () => {
    expect(navBarSrc).toContain("Lock dashboard");
    expect(osTopBarSrc).toContain("Lock dashboard");
  });
});

describe("scanner page", () => {
  it("imports DashboardClient", () => {
    expect(scannerPageSrc).toContain("DashboardClient");
  });

  it("renders DashboardClient with initialReport", () => {
    expect(scannerPageSrc).toContain("initialReport");
  });
});

describe("proof dashboard page", () => {
  it("renders the Reeprov heading", () => {
    expect(dashboardPageSrc).toContain("Reeprov");
  });

  it("links to /dashboard/workflows", () => {
    expect(dashboardPageSrc).toContain("/dashboard/workflows");
  });

  it("links to /dashboard/runs for proof runs", () => {
    expect(dashboardPageSrc).toContain("/dashboard/runs");
  });

  it("mentions live runs section", () => {
    expect(dashboardPageSrc).toContain("Live Proof Runs");
  });
});

describe("runs list page", () => {
  it("renders a Proof Runs heading", () => {
    expect(runsPageSrc).toContain("Proof Runs");
  });

  it("links back to /dashboard", () => {
    expect(runsPageSrc).toContain("/dashboard");
  });

  it("mentions the seed script", () => {
    expect(runsPageSrc).toContain("seed:traces");
  });

  it("references the ingestion endpoints", () => {
    expect(runsPageSrc).toContain("/api/runs/start");
    expect(runsPageSrc).toContain("/api/traces/events");
  });
});
