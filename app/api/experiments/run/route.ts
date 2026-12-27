/**
 * Deprecated name of /api/evaluation-campaigns/run, over the same handler and store. ADR 0012.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { runCampaign } from "@/lib/api/campaigns";
import { authorizeRequest } from "@/lib/auth/accessControl";

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    return await runCampaign("experiment", request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
