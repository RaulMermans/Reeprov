/**
 * POST /api/regressions/gate   Decides whether a candidate may be released, and stores the decision.
 *   Body { baseline_id, candidate_run_id | case_runs: [{ case_id, run_id }], policy_id?, policy_version?,
 *          suite_id?, suite_version?, dataset_id?, dataset_version?, candidate_ref? }
 *   200 { status, exit_code, gate_id, reason_codes, repeated, gateResult, report, artifact }
 * GET  /api/regressions/gate?id=            A stored decision, and whether what it was made from is unchanged.
 * GET  /api/regressions/gate?baseline_id=   The decisions of one baseline, newest first.
 *
 * Any verdict answers 200. Another status means that there is no decision.
 * Auth: x-reeprov-key (owner; POST also a gate credential, GET any project credential)
 * Contract: docs/evaluation/release-gate.md
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { authorizeRequest, mayAccess, type AuthorizeResult } from "@/lib/auth/accessControl";
import { seesFindings } from "@/lib/auth/evaluationAccess";
import { GATE_EXIT_CODE, regressionGatePolicySchema, type RegressionGateResult } from "@/lib/core/contracts/regression";
import { getRegressionBaseline, getRegressionGateResult, listRegressionGateResults } from "@/lib/core/regression/persistence";
import { decideRelease, decisionValidity } from "@/lib/core/regression/releaseGate";

const id = z.string().trim().min(1).max(500);
const version = z.number().int().positive();
const gateInput = z.object({
  baseline_id: id,
  candidate_run_id: id.optional(),
  case_runs: z.array(z.object({ case_id: id, run_id: id })).min(1).max(2_000).optional(),
  policy_id: id.optional(),
  policy_version: version.optional(),
  custom_policy: regressionGatePolicySchema.optional(),
  suite_id: id.optional(),
  suite_version: version.optional(),
  dataset_id: id.optional(),
  dataset_version: version.optional(),
  candidate_ref: z.string().trim().min(1).max(200).optional(),
  persist: z.boolean().default(true),
});

export async function POST(request: Request) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_EVALUATE" });
    const parsed = gateInput.safeParse(await readJsonObject(request));
    if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const body = parsed.data;
    if ((body.candidate_run_id === undefined) === (body.case_runs === undefined)) throw invalidRequest("Give either candidate_run_id or case_runs.");
    if (body.policy_id === undefined && body.policy_version !== undefined) throw invalidRequest("policy_version needs a policy_id.");
    if (body.custom_policy && body.policy_id) throw invalidRequest("Give either policy_id or custom_policy.");
    for (const [what, name, v] of [["suite", body.suite_id, body.suite_version], ["dataset", body.dataset_id, body.dataset_version]] as const) {
      if ((name === undefined) !== (v === undefined)) throw invalidRequest(`${what}_id and ${what}_version go together.`);
    }
    // A pipeline is judged by the policy it was given, and every decision that it gets is on record.
    if (auth.credential && (body.custom_policy || !body.persist)) {
      throw new ApiError(403, "forbidden_scope", "custom_policy and persist: false need the owner's key.", true);
    }

    const decision = await decideRelease({
      baselineId: body.baseline_id,
      candidate: body.case_runs ? { caseRuns: body.case_runs } : { runId: body.candidate_run_id! },
      suite: body.suite_id ? { id: body.suite_id, version: body.suite_version! } : undefined,
      dataset: body.dataset_id ? { id: body.dataset_id, version: body.dataset_version! } : undefined,
      policy: body.custom_policy ?? (body.policy_id ? { id: body.policy_id, version: body.policy_version } : undefined),
      candidateRef: body.candidate_ref,
      persist: body.persist,
      mayUse: (projectId) => mayAccess(auth, projectId),
    });
    const { gateResult, report, artifact, repeated } = decision;
    return NextResponse.json({
      status: gateResult.status, exit_code: artifact.exit_code, gate_id: gateResult.gate_id,
      reason_codes: gateResult.reason_codes, repeated, gateResult, report, artifact,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

/** Reasons can quote recorded content, so a key without that scope gets the codes only. */
function view(auth: AuthorizeResult, gate: RegressionGateResult) {
  if (seesFindings(auth)) return gate;
  const { summary: _summary, failure_reasons: _reasons, warnings: _warnings, ...rest } = gate;
  return rest;
}

export async function GET(request: Request) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });
    const { searchParams } = new URL(request.url);
    const [gateId, baselineId] = [searchParams.get("id"), searchParams.get("baseline_id")];
    if (gateId) {
      const gate = await getRegressionGateResult(gateId);
      const projectId = gate && (gate.bindings?.project_id ?? (await getRegressionBaseline(gate.baseline_id))?.project_id);
      if (!gate || !mayAccess(auth, projectId)) throw new ApiError(404, "gate_not_found", `Gate decision '${gateId}' not found.`, true);
      const validity = await decisionValidity(gate);
      return NextResponse.json({
        gateResult: view(auth, gate),
        exit_code: GATE_EXIT_CODE[gate.status],
        ...validity,
        authorizes_release: validity.current && GATE_EXIT_CODE[gate.status] === 0,
      });
    }
    if (!baselineId) throw invalidRequest("Give id or baseline_id.");
    const baseline = await getRegressionBaseline(baselineId);
    if (!baseline || !mayAccess(auth, baseline.project_id)) throw new ApiError(404, "baseline_not_found", `Regression baseline '${baselineId}' not found.`, true);
    const gates = (await listRegressionGateResults(baselineId)).sort((a, b) => b.created_at.localeCompare(a.created_at));
    return NextResponse.json({ gates: gates.map((g) => ({ ...view(auth, g), exit_code: GATE_EXIT_CODE[g.status] })) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
