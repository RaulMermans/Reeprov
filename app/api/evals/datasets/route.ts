/**
 * GET  /api/evals/datasets                  Datasets the caller may use, without cases for a project credential.
 * GET  /api/evals/datasets?id=&version=     One version. Without `version`, the newest released one.
 * POST /api/evals/datasets                  Stores a version (released, or `state: "DRAFT"`).
 *   { action: "release", dataset_id, version } makes a draft or a historical version permanent.
 *
 * A released version never changes. docs/evaluation/datasets.md
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { mayUseAsset, positiveVersion } from "@/lib/auth/evaluationAccess";
import { datasetStateSchema, evalCaseSchema, type EvalDataset } from "@/lib/core/contracts/evalDefinitions";
import { getEvalDataset, listDatasetVersions, listEvalDatasets, releaseEvalDataset, saveEvalDataset } from "@/lib/core/evals/persistence";

const version = z.number().int().positive();
const datasetInput = z.object({
  dataset_id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().optional(),
  source: z.string().optional(),
  project_id: z.string().min(1).optional(),
  version: version.optional(),
  state: datasetStateSchema.optional(),
  created_at: z.string().optional(),
  cases: z.array(evalCaseSchema).default([]),
}); // Other keys, a caller's content_hash among them, are ignored.
const releaseInput = z.object({ action: z.literal("release"), dataset_id: z.string().min(1), version });

const summary = ({ cases, ...rest }: EvalDataset) => ({ ...rest, case_ids: cases.map((c) => c.case_id) });

export async function GET(request: Request) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    // Cases hold inputs and expectations: for the owner, and for keys that evaluate or read content.
    const withCases = !auth.credential || auth.credential.scopes.some((s) => s === "content:read" || s === "evaluations:write");
    const view = (dataset: EvalDataset) => (withCases ? dataset : summary(dataset));
    if (!id) {
      return NextResponse.json({ datasets: (await listEvalDatasets()).filter((d) => mayUseAsset(auth, d)).map(view) });
    }
    const wanted = positiveVersion(searchParams.get("version"));
    const versions = wanted === undefined ? await listDatasetVersions(id) : [];
    const dataset = wanted === undefined
      ? versions.find((d) => d.state === "RELEASED") ?? versions[0] ?? null
      : await getEvalDataset(id, wanted);
    if (!dataset || !mayUseAsset(auth, dataset)) {
      throw new ApiError(404, "dataset_not_found", `Dataset '${id}${wanted === undefined ? "" : `@${wanted}`}' not found.`, true);
    }
    return NextResponse.json({ dataset: view(dataset) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const body = await readJsonObject(request);
    const parsed = body["action"] === undefined ? datasetInput.safeParse(body) : releaseInput.safeParse(body);
    if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const dataset = "action" in parsed.data
      ? await releaseEvalDataset(parsed.data.dataset_id, parsed.data.version)
      : await saveEvalDataset(parsed.data);
    return NextResponse.json({ dataset }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
