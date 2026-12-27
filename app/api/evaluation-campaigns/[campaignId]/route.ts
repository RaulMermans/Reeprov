/**
 * Evaluation campaigns: arms, variables and repetitions over a recorded run. ADR 0012.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { showCampaign } from "@/lib/api/campaigns";
import { authorizeRequest } from "@/lib/auth/accessControl";

export async function GET(request: Request, context: { params: Promise<{ campaignId: string }> }) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    return await showCampaign("campaign", (await context.params).campaignId);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
