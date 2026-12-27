/**
 * POST /api/runs/[runId]/fork
 * Creates a derived run from a specified historical checkpoint.
 *
 * Auth: x-reeprov-key
 */

import { parseField, readFields } from "@/lib/api/readJson";
import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { ForkRuntime } from "@/lib/core/fork/runtime";
import { experimentMutationSchema } from "@/lib/core/contracts/lineage";
import { forkExecutionModeSchema } from "@/lib/core/fork/contracts";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const { runId } = await params;

    const source = await getCanonicalRun(runId);
    if (!source) {
      return NextResponse.json(
        { message: `Run "${runId}" not found.` },
        { status: 404 }
      );
    }

    const body = await readFields(request, { string: ["checkpoint_id", "checkpointId"] });

    const checkpointId = body.checkpoint_id ?? body.checkpointId;
    if (!checkpointId) {
      return NextResponse.json(
        { message: "Missing required parameter 'checkpoint_id'." },
        { status: 400 }
      );
    }

    const runtime = new ForkRuntime(source, checkpointId, {
      mutations: parseField("mutations", experimentMutationSchema.array(), body.mutations ?? []),
      executionMode: parseField("execution_mode", forkExecutionModeSchema, body.execution_mode ?? "SAFE_OFFLINE_FORK"),
      persist: true,
    });

    const result = await runtime.fork();

    const statusCode = result.status === "COMPLETED" ? 200 : result.status === "BLOCKED" ? 403 : 400;
    return NextResponse.json(result, { status: statusCode });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
