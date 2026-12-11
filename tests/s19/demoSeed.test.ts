import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_INVESTIGATION_ID } from "@/lib/core/contracts/investigation";
import { getInvestigation } from "@/lib/core/investigation/persistence";
import { getRunComparison } from "@/lib/core/comparison/persistence";
import { DemoProjectManager } from "@/lib/projects/demoProject";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "s19-demo-"));
  process.env["AGENTPULSE_STORE_DIR"] = tmpDir;
  process.env["REEPROV_STORE_DIR"] = tmpDir;
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("S19 demo seed integrity", () => {
  it("attaches a comparison whose baseline is the investigation failure run", async () => {
    const result = await DemoProjectManager.setupDemoProject();
    const inv = await getInvestigation(DEMO_INVESTIGATION_ID);
    expect(inv).toBeTruthy();
    expect(inv!.baselineRunId).toBe(result.failureRunId);
    expect(inv!.fixture).toBe(true);
    expect(inv!.resolution?.kind).toBe("manual");
    const comparisonId = inv!.experiments[0]?.comparisonId ?? inv!.comparisonRefs[0];
    expect(comparisonId).toBeTruthy();
    const comparison = await getRunComparison(comparisonId!);
    expect(comparison?.baseline_run_id).toBe(result.failureRunId);
    expect(comparison?.candidate_run_id).toBe(result.successRunId);
  });
});
