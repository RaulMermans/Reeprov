import { NextResponse } from "next/server";
import { ProjectStore } from "@/lib/projects/projectStore";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { apiErrorResponse } from "@/lib/api/errors";

interface RouteParams {
  params: Promise<{ projectId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { projectId } = await params;
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE", projectId });
    const result = await ProjectStore.rotateIngestKey(projectId);
    if (!result) {
      return NextResponse.json({ error: "not_found", message: "Project not found." }, { status: 404 });
    }
    return NextResponse.json({
      project: result.project,
      rawIngestKey: result.rawIngestKey,
      warning: "This key is shown only once. Store it now — Reeprov never displays the full value again.",
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const { projectId } = await params;
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE", projectId });
    const project = await ProjectStore.revokeIngestKey(projectId);
    if (!project) {
      return NextResponse.json({ error: "not_found", message: "Project not found." }, { status: 404 });
    }
    return NextResponse.json({ project });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
