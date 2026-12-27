/**
 * The release gate and what it is decided from.
 *
 *   reeprov gate <run id> --baseline <id> [--policy <id>[@<version>] | <file.json>] [--ref <text>] [--json]
 *   reeprov gate --cases <file.json> --baseline <id> ...      one run per dataset case
 *   reeprov gate ... --url <server>                           decide on a server, with REEPROV_GATE_KEY
 *   reeprov dataset show|release <id>@<version>
 *
 * Without --url it works on the store that this environment names, through the
 * same service as POST /api/regressions/gate. Exit codes: docs/evaluation/release-gate.md
 */

import { readFile } from "node:fs/promises";
import { regressionGatePolicySchema } from "../lib/core/contracts/regression";
import { main, NO_DECISION, parseOptions, requestBody } from "../integrations/ci/reeprov-gate.mjs";
import type { ReleaseGateRequest } from "../lib/core/regression/releaseGate";

/** Whether these arguments are for this file. The rest of `dataset` is older and stays where it was. */
export const isGateCommand = (args: string[]): boolean =>
  args[0] === "gate" || (args[0] === "regression" && args[1] === "check") || (args[0] === "dataset" && ["show", "release"].includes(args[1] ?? ""));

export async function runGateCli(args: string[]): Promise<number> {
  if (args[0] === "dataset") return dataset(args[1]!, args[2]);
  const rest = args.slice(args[0] === "gate" ? 1 : 2);
  // The candidate comes first, without a flag.
  const argv = rest[0] && !rest[0].startsWith("--") ? ["--run", ...rest] : rest;
  if (argv.includes("--url")) return main(argv);
  try {
    return await decideLocally(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(argv.includes("--json") ? JSON.stringify({ status: "NO_DECISION", exit_code: NO_DECISION, error: message }) : `No decision: ${message}`);
    return NO_DECISION;
  }
}

async function decideLocally(argv: string[]): Promise<number> {
  const options = parseOptions(argv);
  const policyFile = options.policy?.endsWith(".json") ? options.policy : undefined;
  const body = await requestBody({ ...options, policy: policyFile ? undefined : options.policy });
  const { decideRelease } = await import("../lib/core/regression/releaseGate");
  const { closeDb } = await import("../lib/db/client");
  let policy: ReleaseGateRequest["policy"];
  if (policyFile) policy = regressionGatePolicySchema.parse(JSON.parse(await readFile(policyFile, "utf8")));
  else if (body.policy_id) policy = { id: body.policy_id, version: body.policy_version };
  try {
    const { gateResult, artifact } = await decideRelease({
      baselineId: body.baseline_id,
      candidate: body.case_runs ? { caseRuns: body.case_runs } : { runId: body.candidate_run_id! },
      suite: body.suite_id ? { id: body.suite_id, version: body.suite_version! } : undefined,
      dataset: body.dataset_id ? { id: body.dataset_id, version: body.dataset_version! } : undefined,
      policy, candidateRef: body.candidate_ref,
    });
    if (options.json) {
      console.log(JSON.stringify(artifact, null, 2));
      return artifact.exit_code;
    }
    console.log(`Reeprov release gate: ${gateResult.status}`);
    console.log(`  Decision:  ${gateResult.gate_id}`);
    console.log(`  Baseline:  ${gateResult.baseline_id}`);
    console.log(`  Candidate: ${gateResult.bindings?.candidate.runs.map((r) => r.run_id).join(", ") || gateResult.candidate_run_id}`);
    console.log(`  Policy:    ${gateResult.policy_id}@${gateResult.policy_version}`);
    console.log(`  Reasons:   ${gateResult.reason_codes.join(", ") || "none"}`);
    console.log(`  ${gateResult.summary}`);
    for (const reason of gateResult.failure_reasons) console.log(`  - ${reason}`);
    return artifact.exit_code;
  } finally {
    await closeDb();
  }
}

async function dataset(action: string, name: string | undefined): Promise<number> {
  const match = /^(.+)@v?([1-9]\d*)$/.exec(name ?? "");
  if (!match) {
    console.error(`Usage: reeprov dataset ${action} <id>@<version>`);
    return 2;
  }
  const { getEvalDataset, releaseEvalDataset } = await import("../lib/core/evals/persistence");
  const { closeDb } = await import("../lib/db/client");
  try {
    const found = action === "release" ? await releaseEvalDataset(match[1]!, Number(match[2])) : await getEvalDataset(match[1]!, Number(match[2]));
    if (!found) throw new Error(`Dataset '${name}' not found.`);
    console.log(JSON.stringify(found, null, 2));
    return 0;
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await closeDb();
  }
}
