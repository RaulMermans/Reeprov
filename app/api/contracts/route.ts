/**
 * GET /api/contracts
 *   What this server speaks: the API version, the routes that a project's own
 *   keys open, and the versions and vocabulary of the replay and archive
 *   contracts. For a client that checks compatibility before it relies on them.
 *   Auth: any project credential, or the owner
 */

import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { describeApi } from "@/lib/api/publicApi";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { BOUNDARY_CONTRACT_VERSION, BOUNDARY_FIELD_ALIASES } from "@/lib/core/capture/boundaryContract";
import { HOST_RUNNER_CAPABILITIES } from "@/lib/core/external/capabilities";
import { divergenceTypeSchema, replayStatusSchema } from "@/lib/core/replay/contracts";

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "PROJECT_READ" });
    return NextResponse.json({
      ...describeApi(),
      boundary: { version: BOUNDARY_CONTRACT_VERSION, fields: BOUNDARY_FIELD_ALIASES },
      host: HOST_RUNNER_CAPABILITIES,
      replay: { statuses: replayStatusSchema.options, divergence_types: divergenceTypeSchema.options },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
