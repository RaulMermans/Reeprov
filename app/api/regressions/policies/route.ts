/**
 * GET  /api/regressions/policies   Gate policies of this instance. Auth: owner or any project credential.
 * POST /api/regressions/policies   Stores a policy version, which never changes afterwards. Auth: owner.
 */

import { NextResponse } from "next/server";
import { apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { regressionGatePolicySchema } from "@/lib/core/contracts/regression";
import { listRegressionGatePolicies, saveRegressionGatePolicy } from "@/lib/core/regression/persistence";
import { DEFAULT_GATE_POLICY } from "@/lib/core/regression/releaseGate";

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "PROJECT_READ" });
    const stored = await listRegressionGatePolicies();
    const named = stored.some((p) => p.policy_id === DEFAULT_GATE_POLICY.policy_id && p.version === 1);
    return NextResponse.json({ policies: named ? stored : [DEFAULT_GATE_POLICY, ...stored] });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const parsed = regressionGatePolicySchema.safeParse(await readJsonObject(request));
    if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    if (parsed.data.policy_id === DEFAULT_GATE_POLICY.policy_id && parsed.data.version === 1) {
      throw invalidRequest(`'${DEFAULT_GATE_POLICY.policy_id}@1' is built in. Use another policy_id or version.`);
    }
    return NextResponse.json({ policy: await saveRegressionGatePolicy(parsed.data) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
