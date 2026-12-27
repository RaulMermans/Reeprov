/**
 * GET  /api/projects/[projectId]/credentials: the project's credentials, without keys.
 * POST /api/projects/[projectId]/credentials: issues one. The key is in this answer only.
 *   Body { role: "read" | "runner" | "gate", label, include_content?, expires_in_days? }
 *
 * Auth: x-reeprov-key (owner)
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { credentialRoleSchema, issueCredential, listCredentials } from "@/lib/auth/projectCredentials";
import { inExistingProject } from "@/lib/projects/existingProject";

interface RouteParams {
  params: Promise<{ projectId: string }>;
}

const issueSchema = z.object({
  role: credentialRoleSchema,
  label: z.string().trim().min(1).max(100),
  include_content: z.boolean().default(false),
  expires_in_days: z.number().positive().max(3650).optional(),
}).strict();

export async function GET(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const { projectId } = await params;
    return NextResponse.json({ credentials: await inExistingProject(projectId, (id) => listCredentials(id)) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const { projectId } = await params;
    const parsed = issueSchema.safeParse(await readJsonObject(request));
    if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const { role, label, include_content, expires_in_days } = parsed.data;
    const issued = await inExistingProject(projectId, (id) => issueCredential({
      projectId: id, role, label, includeContent: include_content,
      expiresAt: expires_in_days ? new Date(Date.now() + expires_in_days * 86_400_000).toISOString() : undefined,
    }));
    return NextResponse.json(issued, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
