/** A claim must never read as a verification. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as compare } from "@/app/api/runs/compare/route";
import { EvidencePanel } from "@/components/proof-layer/EvidencePanel";
import { associateCandidate, createExperiment } from "@/lib/core/investigation/experimentWorkflow";
import { createInvestigation } from "@/lib/core/investigation/service";
import { ProjectStore } from "@/lib/projects/projectStore";
import type { NextRequest } from "next/server";
import { artifact, post, storeRun, useTempStore } from "./helpers";

const AT = "2026-01-01T00:00:00.000Z";
const FIX = { mutation_id: "m", mutation_type: "state_patch" as const, target_identifier: "/config/x", description: "x", mutated_value: 1 };
const checkpoint = {
  checkpoint_id: "cp", created_at: AT, step_id: "base_s1", step_index: 0,
  resume_adapter: { adapter_id: "agent.a", adapter_version: "1" },
};
let cleanup: () => Promise<void>;
beforeEach(async () => { ({ cleanup } = await useTempStore()); });
afterEach(() => cleanup());

describe("controlled candidate association", () => {
  async function experiment(mutations: typeof FIX[] = []) {
    await ProjectStore.createProject({ id: "p", name: "p" });
    await storeRun("base", "p", { checkpoints: [checkpoint] });
    const inv = await createInvestigation({ projectId: "p", baselineRunId: "base", title: "t", actor: "t" });
    return createExperiment(inv.id, inv.version, { mode: "controlled_checkpoint_fork", checkpointId: "cp", mutations, runtimeAdapterId: "agent.a" });
  }
  const fork = (lineage: Record<string, unknown>, adapterId?: string) => storeRun("child", "p", {
    lineage: { parent_run_id: "base", baseline_run_id: "base", fork_checkpoint_id: "cp", mutations: [], ...lineage },
    provenance: { capture_method: "imported_fixture", metadata: adapterId ? { fork: { adapter: { adapter_id: adapterId } } } : {} },
  });
  const associate = (created: Awaited<ReturnType<typeof experiment>>) =>
    associateCandidate(created.investigation.id, created.investigation.version, created.experiment.id, "child", {
      correlationNonce: created.experiment.hostCorrelation?.nonce,
    });

  it("accepts the candidate that matches the specification", async () => {
    const created = await experiment([FIX]);
    await fork({ mutations: [FIX] }, "agent.a");
    expect((await associate(created)).workflowExperiments[0]?.candidateRunId).toBe("child");
  });

  it("rejects a candidate that names no adapter", async () => {
    const created = await experiment([FIX]);
    await fork({ mutations: [FIX] });
    await expect(associate(created)).rejects.toMatchObject({ code: "incorrect_adapter" });
  });

  it("rejects a mutation the specification does not mention", async () => {
    const created = await experiment();
    await fork({ mutations: [FIX] }, "agent.a");
    await expect(associate(created)).rejects.toMatchObject({ code: "incorrect_mutation" });
  });
});

describe("comparison", () => {
  it("refuses runs of different projects", async () => {
    await storeRun("a", "p1");
    await storeRun("b", "p2");
    const res = await compare(post("/api/runs/compare", { baseline_run_id: "a", candidate_run_id: "b" }) as NextRequest);
    expect(res.status).toBe(409);
  });
});

describe("evidence panel", () => {
  const render = (events: unknown[]) => renderToStaticMarkup(createElement(EvidencePanel, {
    runId: "r",
    initialArtifact: artifact("r", "p", {
      evidence: { verification_events: events, final_outcome: { status: "SUCCESS", verification_status: "PASS", completed_at: AT } },
    }),
  }));
  const verification = (origin: string, authority: string) => ({
    event_id: "v", run_id: "r", target_type: "run", sequence_index: 0, event_type: "verification.passed", actor: "a", status: "PASSED", summary: "s",
    timestamp: AT, origin, authority,
  });

  it("labels a verdict nobody observed as asserted", () => {
    expect(render([])).toContain("Verification: PASS (asserted)");
    expect(render([verification("agent_asserted", "asserted")])).toContain("Verification: PASS (asserted)");
    expect(render([verification("externally_observed", "asserted")])).toContain("Verification: PASS (asserted)");
    expect(render([verification("system_recorded", "authoritative")])).not.toContain("(asserted)");
  });
});
