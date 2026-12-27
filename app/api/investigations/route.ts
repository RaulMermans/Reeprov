import { readFields } from "@/lib/api/readJson";
import { apiErrorResponse } from "@/lib/api/errors";
import { NextResponse } from "next/server";
import { AccessControlError, authorizeRequest } from "@/lib/auth/accessControl";
import { InvestigationConcurrencyError } from "@/lib/core/investigation/persistence";
import {
  createInvestigation,
  InvestigationError,
  listInvestigationsFor,
  suggestedTitle,
} from "@/lib/core/investigation/service";
import { getRunStore } from "@/lib/db/getStores";

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    const { searchParams } = new URL(request.url);
    const investigations = await listInvestigationsFor({
      projectId: searchParams.get("projectId") ?? searchParams.get("project_id") ?? undefined,
      status: searchParams.get("status") ?? undefined,
      baselineRunId: searchParams.get("baselineRunId") ?? searchParams.get("baseline") ?? undefined,
      q: searchParams.get("q") ?? undefined,
    });
    return NextResponse.json({ investigations });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const body = (await readFields(request, { string: ["projectId", "baselineRunId", "title", "description"] })) as {
      projectId?: string;
      baselineRunId?: string;
      title?: string;
      description?: string;
    };
    if (!body.projectId || !body.baselineRunId) {
      return NextResponse.json({ error: "projectId and baselineRunId are required." }, { status: 400 });
    }
    const run = await getRunStore().getRun(body.baselineRunId);
    const title = body.title ?? suggestedTitle(run?.runRecord.summary, body.baselineRunId);
    const investigation = await createInvestigation({
      projectId: body.projectId,
      baselineRunId: body.baselineRunId,
      title,
      description: body.description,
      actor: auth.projectId ?? "operator",
    });
    return NextResponse.json({ investigation }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}

function jsonError(error: unknown) {
  if (error instanceof AccessControlError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof InvestigationError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof InvestigationConcurrencyError) {
    return NextResponse.json({ error: error.message, code: "version_conflict", currentVersion: error.currentVersion }, { status: 409 });
  }
  return apiErrorResponse(error);
}
