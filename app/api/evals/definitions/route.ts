import { NextRequest, NextResponse } from "next/server";
import {
  listEvalDefinitions,
  saveEvalDefinition,
} from "@/lib/core/evals/persistence";
import { evalDefinitionSchema } from "@/lib/core/contracts/evalDefinitions";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { apiErrorResponse } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { parseBody } from "@/lib/auth/evaluationAccess";

export async function GET(request: NextRequest) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    const definitions = await listEvalDefinitions();
    return NextResponse.json({ definitions });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const body = await readJsonObject(request);
    const definition = await saveEvalDefinition(parseBody(evalDefinitionSchema, {
      ...body,
      content_hash: "", // computed from the content when it is stored
      created_at: body["created_at"] || new Date().toISOString(),
    }));
    return NextResponse.json({ definition }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
