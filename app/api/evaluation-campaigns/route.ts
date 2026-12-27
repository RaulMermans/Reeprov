/**
 * Evaluation campaigns: arms, variables and repetitions over a recorded run. ADR 0012.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { listCampaigns, storeCampaign } from "@/lib/api/campaigns";
import { authorizeRequest } from "@/lib/auth/accessControl";

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    return await listCampaigns("campaign");
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    return await storeCampaign("campaign", request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
