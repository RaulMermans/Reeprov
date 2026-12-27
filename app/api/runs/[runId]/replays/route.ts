/**
 * GET  /api/runs/[runId]/replays — replay results recorded for a run.
 * POST /api/runs/[runId]/replays — store a replay produced by the
 *   developer-side host runner (`reeprov host-replay --upload`).
 *
 * The server never executes host code. It validates the uploaded result's
 * schema and compares its claims with the stored recording, scrubs it under the run's
 * capture policy, and stores it as a runner-reported replay.
 *
 * The body is { replay, attestation? }. The attestation is an envelope signed by
 * a registered runner key (lib/core/attestation/envelope.ts). Without one, only
 * the owner may upload, and the result is stored as unsigned.
 *
 * 201 STORED, 200 DUPLICATE for the same result again, 409 for the same id with
 * other content, 422 when a claim, the signature or a binding does not hold.
 *
 * Auth: x-reeprov-key (owner, or a project credential with content:read to
 *   read and results:write to submit)
 */

import { NextResponse } from "next/server";
import { apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { requireRunAccess, runNotFound } from "@/lib/auth/runAccess";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { capturePolicyForRun } from "@/lib/core/capture/runPolicy";
import { sanitizeCanonicalRecord } from "@/lib/core/capture/redaction";
import { replayResultSchema } from "@/lib/core/replay/contracts";
import { readJsonObject } from "@/lib/api/readJson";
import { resultDigest } from "@/lib/core/attestation/envelope";
import { ResultRefused } from "@/lib/core/attestation/refused";
import { listRunnerKeys } from "@/lib/core/attestation/registry";
import { attribute, readAttestation, refusal, requireRepeat, submitting, withStoredContent } from "@/lib/core/attestation/submission";
import { replayClaimErrors } from "@/lib/core/external/uploadValidation";
import { getReplayResult, listReplaysForRun, replayLock, saveReplayResult } from "@/lib/core/replay/persistence";
import { replayTrust } from "@/lib/core/trust/evidenceTrust";
import { faultPoint } from "@/lib/storage/faultPoint";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "PROJECT_CONTENT" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);
    const replays = await listReplaysForRun(runId);
    const keys = replays.some((r) => r.attribution) ? await runnerKeysOf(runId) : [];
    return NextResponse.json({ run_id: runId, replays, trust: Object.fromEntries(replays.map((r) => [r.replay_id, replayTrust(r, keys)])) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "RESULT_SUBMIT" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);
    const body = await readJsonObject(request);
    const parsed = replayResultSchema.safeParse(body["replay"]);
    if (!parsed.success) throw invalidRequest(`Invalid replay result: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    const { attribution: _claimed, ...replay } = parsed.data;
    const signed = readAttestation(body["attestation"]);
    const projectId = (await getCanonicalRun(runId))?.identity.project_id;
    if (!projectId) throw runNotFound(runId);

    const stored = await submitting(auth, [runId], signed, projectId, async () => {
      // A replay id is unique in the whole store, not only in this run.
      return withStoreTransaction([replayLock(replay.replay_id)], async () => {
        const source = await getCanonicalRun(runId);
        if (!source || source.identity.project_id !== projectId) throw runNotFound(runId);
        const safe = sanitizeCanonicalRecord(replay, capturePolicyForRun(source));
        const existing = await getReplayResult(replay.replay_id);
        if (existing) {
          const { attribution, ...content } = existing;
          requireRepeat({ attribution, sameContent: resultDigest(content) === resultDigest(safe) }, body["replay"], signed);
          return { result: existing, repeated: true };
        }
        const errors = replayClaimErrors(replay, source);
        if (errors.length > 0) throw new ResultRefused(422, errors);
        const attribution = await attribute(auth, source, {
          type: "HOST_REPLAY", id: replay.replay_id, received: body["replay"],
          adapter: replay.host_execution?.adapter, checkpointId: replay.host_execution?.checkpoint_id,
        }, signed);
        const result = { ...safe, attribution: withStoredContent(attribution, safe) };
        faultPoint("result.before_store");
        await saveReplayResult(result);
        return { result, repeated: false };
      });
    });
    const { result, repeated } = stored;
    return NextResponse.json({
      status: repeated ? "DUPLICATE" : "STORED", replay_id: result.replay_id, verification: result.verification,
      attribution: result.attribution?.status ?? "UNSIGNED",
    }, { status: repeated ? 200 : 201 });
  } catch (error) {
    return refusal(error);
  }
}

async function runnerKeysOf(runId: string) {
  const projectId = (await getCanonicalRun(runId))?.identity.project_id;
  return projectId ? listRunnerKeys(projectId) : [];
}
