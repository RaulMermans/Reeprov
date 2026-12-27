import { NextRequest, NextResponse } from "next/server";
import {
  listEvalSuites,
  saveEvalSuite,
  getEvalSuite,
} from "@/lib/core/evals/persistence";
import { evalSuiteSchema } from "@/lib/core/contracts/evalDefinitions";
import { mayUseAsset, parseBody, positiveVersion } from "@/lib/auth/evaluationAccess";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { apiErrorResponse } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";

export async function GET(request: NextRequest) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_READ" });
    const { searchParams } = new URL(request.url);
    const suiteId = searchParams.get("id");
    const versionStr = searchParams.get("version");

    if (suiteId) {
      const version = positiveVersion(versionStr) ?? 1;
      const suite = await getEvalSuite(suiteId, version);
      if (!suite || !mayUseAsset(auth, suite)) {
        return NextResponse.json({ error: `Suite '${suiteId}' not found.` }, { status: 404 });
      }
      return NextResponse.json({ suite });
    }

    const suites = (await listEvalSuites()).filter((s) => mayUseAsset(auth, s));
    return NextResponse.json({ suites });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const body = await readJsonObject(request);
    // Fingerprints are computed from the content when it is stored.
    const server = { created_at: body["created_at"] || new Date().toISOString(), content_hash: "" };
    const suite = await saveEvalSuite(parseBody(evalSuiteSchema, {
      ...body, ...server,
      ...(Array.isArray(body["definitions"]) ? { definitions: body["definitions"].map((d) => ({ created_at: server.created_at, ...d, content_hash: "" })) } : {}),
    }));
    return NextResponse.json({ suite }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
