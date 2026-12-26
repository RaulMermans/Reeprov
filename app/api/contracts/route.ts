/**
 * GET /api/contracts
 *   The versions and vocabulary of the replay contracts, for a client that
 *   checks compatibility before it sends or replays anything.
 *   Auth: x-reeprov-key (dashboard read)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { BOUNDARY_CONTRACT_VERSION, BOUNDARY_FIELD_ALIASES } from "@/lib/core/capture/boundaryContract";
import { HOST_RUNNER_CAPABILITIES } from "@/lib/core/external/capabilities";
import { divergenceTypeSchema, replayStatusSchema } from "@/lib/core/replay/contracts";

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    return NextResponse.json({
      boundary: { version: BOUNDARY_CONTRACT_VERSION, fields: BOUNDARY_FIELD_ALIASES },
      host: HOST_RUNNER_CAPABILITIES,
      replay: { statuses: replayStatusSchema.options, divergence_types: divergenceTypeSchema.options },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
