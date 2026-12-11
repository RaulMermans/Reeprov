import { DEMO_INVESTIGATION_ID } from "../contracts/investigation";
import { getInvestigation, saveInvestigation } from "./persistence";
import { createInvestigation, addHypothesis, attachEvidence, attachExperiment, recordResolution } from "./service";
const DEMO_PROJECT_ID = "demo-support-agent";

/** Seeded, labeled fixture investigation for the public demo. Not a live acceptance harness. */
export async function seedDemoInvestigation(failureRunId: string, successRunId: string, comparisonId?: string): Promise<void> {
  const existing = await getInvestigation(DEMO_INVESTIGATION_ID);
  if (existing) return;
  let inv = await createInvestigation({
    projectId: DEMO_PROJECT_ID,
    baselineRunId: failureRunId,
    title: "Incorrect low-severity classification on a high-impact incident",
    description: "Fixture walkthrough: the demo support agent classified a high-impact incident as low severity. Synthetic investigation record for public inspection.",
    actor: "demo",
    fixture: true,
  });
  inv = await addHypothesis(inv.id, inv.version, {
    statement: "Customer-impact evidence was ignored during severity classification.",
    failureCategory: "MODEL_REASONING",
  }, "demo");
  inv = await attachEvidence(inv.id, inv.version, {
    kind: "execution",
    sourceId: failureRunId,
    runId: failureRunId,
    annotation: "Baseline failed execution (fixture).",
  }, "demo");
  inv = await attachExperiment(inv.id, inv.version, {
    kind: "linked_alternative",
    candidateRunId: successRunId,
    comparisonId,
    mutation: "Linked demo success run as an alternative trajectory. Not a controlled fork.",
  }, "demo");
  inv = await recordResolution(inv.id, inv.version, {
    kind: "manual",
    summary: "Fixture closed as a labeled demonstration. No verified improvement is claimed.",
    remainingUncertainty: "Public demo data is synthetic. Replay and evaluation claims follow the existing demo artifacts only.",
  }, "demo");
  // verificationStatus remains unverified; demo visitors cannot mutate experiments.
  await saveInvestigation({ ...inv, fixture: true, status: "resolved" });
}
