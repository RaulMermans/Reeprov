/**
 * GET  /api/projects/[projectId]/runner-keys: registered public signing keys.
 * POST /api/projects/[projectId]/runner-keys: registers one.
 *   Body { name, public_key, replaces? }. `replaces` names the key_id of the
 *   key that this one rotates out. A private key is refused; it must stay on
 *   the runner.
 *
 * Auth: x-reeprov-key (owner)
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { listRunnerKeys, registerRunnerKey } from "@/lib/core/attestation/registry";
import { inExistingProject } from "@/lib/projects/existingProject";

interface RouteParams {
  params: Promise<{ projectId: string }>;
}

const registerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  public_key: z.string().min(1).max(4000),
  replaces: z.string().optional(),
}).strict();

export async function GET(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const { projectId } = await params;
    return NextResponse.json({ runner_keys: await inExistingProject(projectId, (id) => listRunnerKeys(id)) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    await authorizeRequest(request, { capability: "ADMIN" });
    const { projectId } = await params;
    const parsed = registerSchema.safeParse(await readJsonObject(request));
    if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const { name, public_key, replaces } = parsed.data;
    const runner_key = await inExistingProject(projectId, (id) => registerRunnerKey({ projectId: id, name, publicKey: public_key, replaces }));
    return NextResponse.json({ runner_key }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
