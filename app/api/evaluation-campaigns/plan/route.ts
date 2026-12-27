/**
 * Evaluation campaigns: arms, variables and repetitions over a recorded run. ADR 0012.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { planCampaign } from "@/lib/api/campaigns";
import { authorizeRequest } from "@/lib/auth/accessControl";

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    return await planCampaign("campaign", request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
