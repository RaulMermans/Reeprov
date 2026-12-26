/**
 * POST /api/runs/[runId]/forks
 *
 * Stores a child run produced by the developer-side host runner
 * (`reeprov host-fork --upload`). The server never executes host code; it
 * verifies lineage, the checkpoint's state validity, adapter identity, the
 * resume proof (execution started at the checkpoint's resume step and the
 * prefix was not re-executed), prefix non-duplication and the absence of
 * live side effects before persisting the child.
 *
 * The body is { child_artifact, attestation? }, with the same rules for the
 * attestation as POST /api/runs/[runId]/replays.
 *
 * Auth: x-reeprov-key (owner, or a project credential with results:write)
 */

import { NextResponse } from "next/server";
import { invalidRequest } from "@/lib/api/errors";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { splitPayloads } from "@/lib/core/capture/payloads";
import { capturePolicyForRun } from "@/lib/core/capture/runPolicy";
import { sanitizeCanonicalRecord } from "@/lib/core/capture/redaction";
import { canonicalJsonStringify } from "@/lib/core/capture/hashing";
import { readJsonObject } from "@/lib/api/readJson";
import { requireRunAccess, runNotFound } from "@/lib/auth/runAccess";
import type { ResultAttribution } from "@/lib/core/attestation/attribution";
import { ResultRefused } from "@/lib/core/attestation/refused";
import { attribute, readAttestation, refusal, requireRepeat, submitting, withStoredContent } from "@/lib/core/attestation/submission";
import type { ResumeAdapterIdentity } from "@/lib/core/contracts/lineage";
import { runArtifactSchema, type RunArtifact } from "@/lib/core/contracts/runArtifact";
import { faultPoint } from "@/lib/storage/faultPoint";
import { validateUploadedFork } from "@/lib/core/external/uploadValidation";
import { assessCheckpoint, verifiedResumesFrom } from "@/lib/core/fork/restorability";
import { getChildren } from "@/lib/core/fork/lineage";

interface RouteParams {
  params: Promise<{ runId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await authorizeRequest(request, { capability: "RESULT_SUBMIT" });
    const { runId } = await params;
    await requireRunAccess(auth, runId);
    const body = await readJsonObject(request);
    const parsed = runArtifactSchema.safeParse(body["child_artifact"]);
    if (!parsed.success) throw invalidRequest(`Invalid child artifact: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    const uploaded = withAttribution(parsed.data, undefined);
    const childId = uploaded.identity.run_id;
    const signed = readAttestation(body["attestation"]);
    const projectId = (await getCanonicalRun(runId))?.identity.project_id;
    if (!projectId) throw runNotFound(runId);

    const { child, checkpoint, repeated } = await submitting(auth, [runId, childId], signed, projectId, async () => {
      const parent = await getCanonicalRun(runId);
      if (!parent || parent.identity.project_id !== projectId) throw runNotFound(runId);
      const safe = sanitizeCanonicalRecord(uploaded, capturePolicyForRun(parent));

      const existing = await getCanonicalRun(childId);
      if (existing) {
        const sameContent = canonicalJsonStringify(withAttribution(existing, undefined)) === canonicalJsonStringify(splitPayloads(safe).artifact);
        requireRepeat({ attribution: existing.provenance.attribution, sameContent }, body["child_artifact"], signed);
        return { child: existing, checkpoint: undefined, repeated: true };
      }

      const validation = validateUploadedFork(parent, safe);
      if (!validation.ok) throw new ResultRefused(422, validation.errors);
      const fork = safe.provenance.metadata?.["fork"] as { adapter?: ResumeAdapterIdentity } | undefined;
      const attribution = await attribute(auth, parent, {
        type: "HOST_FORK", id: childId, received: body["child_artifact"],
        adapter: fork?.adapter, checkpointId: safe.lineage?.fork_checkpoint_id,
      }, signed);
      const stored = withAttribution(safe, withStoredContent(attribution, safe));
      faultPoint("result.before_store");
      await saveCanonicalRun(stored);
      return { child: stored, checkpoint: assessCheckpoint(parent, validation.checkpoint, {
        verifiedResumes: verifiedResumesFrom([...await getChildren(runId), stored]),
      }), repeated: false };
    });
    const attribution = child.provenance.attribution?.status ?? "UNSIGNED";
    if (repeated) return NextResponse.json({ status: "DUPLICATE", derived_run_id: childId, attribution }, { status: 200 });
    return NextResponse.json(
      { status: "STORED", derived_run_id: childId, parent_run_id: runId, checkpoint_assessment: checkpoint, attribution },
      { status: 201 },
    );
  } catch (error) {
    return refusal(error);
  }
}

function withAttribution(run: RunArtifact, attribution: ResultAttribution | undefined): RunArtifact {
  const { attribution: _previous, ...provenance } = run.provenance;
  return { ...run, provenance: attribution ? { ...provenance, attribution } : provenance };
}
