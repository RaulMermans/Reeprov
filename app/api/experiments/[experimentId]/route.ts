/**
 * Deprecated name of /api/evaluation-campaigns/[campaignId], over the same handler and store. ADR 0012.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { showCampaign } from "@/lib/api/campaigns";
import { authorizeRequest } from "@/lib/auth/accessControl";

export async function GET(request: Request, context: { params: Promise<{ experimentId: string }> }) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    return await showCampaign("experiment", (await context.params).experimentId);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
