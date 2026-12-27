/**
 * Deprecated name of /api/evaluation-campaigns, over the same handler and store. ADR 0012.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { listCampaigns, storeCampaign } from "@/lib/api/campaigns";
import { authorizeRequest } from "@/lib/auth/accessControl";

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    return await listCampaigns("experiment");
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    return await storeCampaign("experiment", request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
