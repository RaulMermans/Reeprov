/**
 * GET  /api/evals/runs   Every evaluation. Auth: owner.
 * POST /api/evals/runs   Evaluates stored runs. Auth: owner or a gate credential.
 *   Body { suite_id, suite_version?, run_id }
 *     or { suite_id, suite_version?, dataset_id, dataset_version, case_runs: [{ case_id, run_id }] }
 *   A case without a run counts as missing evidence, and the evaluation is then PARTIAL.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { authorizeRequest, mayAccess } from "@/lib/auth/accessControl";
import { evaluationView } from "@/lib/auth/evaluationAccess";
import { listEvaluationRuns } from "@/lib/core/evals/persistence";
import { evaluateStored } from "@/lib/core/evals/service";

const version = z.coerce.number().int().positive();
const input = z.object({
  suite_id: z.string().min(1),
  suite_version: version.default(1),
  run_id: z.string().min(1).optional(),
  dataset_id: z.string().min(1).optional(),
  dataset_version: version.optional(),
  case_runs: z.array(z.object({ case_id: z.string().min(1), run_id: z.string().min(1) })).min(1).max(2_000).optional(),
});

export async function GET(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    return NextResponse.json({ evaluation_runs: await listEvaluationRuns() });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_EVALUATE" });
    const parsed = input.safeParse(await readJsonObject(request));
    if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const { suite_id, suite_version, run_id, dataset_id, dataset_version, case_runs } = parsed.data;
    const forDataset = dataset_id !== undefined && dataset_version !== undefined && case_runs !== undefined;
    if (run_id ? dataset_id || dataset_version || case_runs : !forDataset) {
      throw invalidRequest("Give run_id, or dataset_id, dataset_version and case_runs.");
    }
    const evaluation = await evaluateStored({
      suite: { id: suite_id, version: suite_version },
      target: run_id ? { runId: run_id } : { dataset: { id: dataset_id!, version: dataset_version! }, caseRuns: case_runs! },
      mayUse: (projectId) => mayAccess(auth, projectId),
    });
    return NextResponse.json({ evaluation_run: evaluationView(auth, evaluation) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
