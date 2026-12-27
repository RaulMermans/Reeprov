/**
 * Establishes who produced an uploaded runner result, and stores it once.
 *
 * Everything runs in one store transaction that also holds the credential and
 * the signing key. So a revocation that was answered is never followed by a
 * result from the revoked key, and a challenge is used up exactly when its
 * result is stored.
 */

import { apiErrorResponse } from "@/lib/api/errors";
import { AccessControlError, type AuthorizeResult } from "@/lib/auth/accessControl";
import { credentialLock, credentialStillValid } from "@/lib/auth/projectCredentials";
import { storing } from "@/lib/ingest/storeRunEvidence";
import { getExperimentDefinition } from "../experiment/persistence";
import { sameAdapter } from "../fork/restorability";
import type { ResumeAdapterIdentity } from "../contracts/lineage";
import type { RunArtifact } from "../contracts/runArtifact";
import { HOST_CONTRACT_VERSION } from "../../../packages/client-typescript/src/host";
import type { ResultAttribution } from "./attribution";
import { baselineFingerprint, readPublicKey, resultDigest, signedEnvelopeSchema, verifyEnvelope, type RunnerResultType, type SignedEnvelope } from "./envelope";
import { ResultRefused } from "./refused";
import { challengeLock, consumeChallenge, findRunnerKey, runnerKeyLock } from "./registry";

export interface UploadedResult {
  type: RunnerResultType;
  id: string;
  /** The result as it was received, before validation, defaults or redaction. */
  received: unknown;
  adapter: ResumeAdapterIdentity | undefined;
  checkpointId: string | undefined;
}

export function readAttestation(value: unknown): SignedEnvelope | undefined {
  if (value === undefined || value === null) return undefined;
  const version = (value as { envelope?: { envelope_version?: unknown } }).envelope?.envelope_version;
  if (version !== undefined && version !== 1) throw new ResultRefused(422, [`ENVELOPE_VERSION_UNSUPPORTED: this server verifies envelope version 1, not ${String(version).slice(0, 20)}.`]);
  const parsed = signedEnvelopeSchema.safeParse(value);
  if (!parsed.success) throw new ResultRefused(422, [`ENVELOPE_INVALID: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`]);
  return parsed.data;
}

/** Runs `fn` with everything locked that decides whether this upload may be stored. */
export async function submitting<T>(
  auth: AuthorizeResult,
  runIds: string[],
  signed: SignedEnvelope | undefined,
  projectId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const keys = [
    ...runIds.map((id) => `run:${id}`),
    ...(auth.credential ? [credentialLock(auth.credential.credentialId)] : []),
    ...(signed ? [runnerKeyLock(projectId, signed.envelope.key_id), challengeLock(signed.envelope.challenge)] : []),
  ];
  return storing(keys, async () => {
    if (auth.credential && !(await credentialStillValid(auth.credential.credentialId))) {
      throw new AccessControlError(401, "invalid_credential", "Invalid, expired or revoked credential.");
    }
    return fn();
  });
}

/**
 * An upload whose result id is taken. A repeat of the same result by the same
 * producer is answered as such; anything else throws. Nothing is changed, so a
 * result stored as unsigned stays unsigned.
 */
export function requireRepeat(
  stored: { attribution: ResultAttribution | undefined; sameContent: boolean },
  received: unknown,
  signed: SignedEnvelope | undefined,
): void {
  const original = stored.attribution?.status === "SIGNED" ? stored.attribution.signed.envelope : undefined;
  const same = stored.sameContent || original?.result_digest === resultDigest(received);
  if (!same) throw new ResultRefused(409, ["RESULT_ID_CONFLICT: this result id is already used for other content. The stored result was not changed."]);
  if (signed && (original?.key_id !== signed.envelope.key_id || original.result_digest !== signed.envelope.result_digest)) {
    throw new ResultRefused(409, ["RESULT_ATTRIBUTION_CONFLICT: this result is already stored with another attribution, which was not changed."]);
  }
}

/** Checks the signature and every binding, uses up the challenge, and returns the attribution to store. */
export async function attribute(
  auth: AuthorizeResult,
  source: RunArtifact,
  result: UploadedResult,
  signed: SignedEnvelope | undefined,
): Promise<ResultAttribution> {
  const now = new Date().toISOString();
  const submitted_by = auth.credential
    ? { role: "RUNNER" as const, credential_id: auth.credential.credentialId }
    : { role: "OWNER" as const };
  if (!signed) {
    if (auth.credential) throw new ResultRefused(422, ["SIGNATURE_REQUIRED: a runner credential can only submit signed results."]);
    return { status: "UNSIGNED", submitted_by, received_at: now };
  }

  const { envelope } = signed;
  const projectId = source.identity.project_id;
  const key = await findRunnerKey(projectId, envelope.key_id);
  // Also the answer for a key of another project.
  if (!key) throw new ResultRefused(422, ["SIGNING_KEY_UNKNOWN: the key is not registered for this project."]);
  if (key.revoked_at) throw new ResultRefused(422, ["SIGNING_KEY_REVOKED: the key was revoked for this project."]);
  if (!verifyEnvelope(signed, readPublicKey(key.public_key))) throw new ResultRefused(422, ["SIGNATURE_INVALID: the signature does not match the envelope."]);

  const errors: string[] = [];
  const bound = (ok: boolean, code: string, what: string) => { if (!ok) errors.push(`${code}: the signed envelope is for another ${what}.`); };
  bound(envelope.project_id === projectId, "PROJECT_MISMATCH", "project");
  bound(envelope.run_id === source.identity.run_id, "RUN_MISMATCH", "run");
  bound(envelope.result_type === result.type, "RESULT_TYPE_MISMATCH", "kind of result");
  bound(envelope.result_id === result.id, "RESULT_ID_MISMATCH", "result id");
  bound(envelope.result_digest === resultDigest(result.received), "RESULT_CONTENT_MISMATCH", "content");
  bound(envelope.checkpoint_id === (result.checkpointId ?? null), "CHECKPOINT_MISMATCH", "checkpoint");
  bound(envelope.adapter === null ? !result.adapter : sameAdapter(envelope.adapter, result.adapter), "ADAPTER_MISMATCH", "adapter");
  if (envelope.baseline_fingerprint !== baselineFingerprint(source)) {
    errors.push("BASELINE_MISMATCH: the result was produced from other evidence than this server holds for the run.");
  }
  if (envelope.host_contract_version.split(".")[0] !== HOST_CONTRACT_VERSION.split(".")[0]) {
    errors.push(`HOST_CONTRACT_UNSUPPORTED: this server accepts host contract ${HOST_CONTRACT_VERSION}, not ${envelope.host_contract_version}.`);
  }
  if (envelope.experiment_id !== null && (await getExperimentDefinition(envelope.experiment_id))?.baseline_run_id !== source.identity.run_id) {
    errors.push("EXPERIMENT_MISMATCH: the experiment does not exist or has another baseline run.");
  }
  if (errors.length > 0) throw new ResultRefused(422, errors);

  const refused = await consumeChallenge(envelope.challenge, projectId, source.identity.run_id, result.id);
  if (refused) throw new ResultRefused(422, [refused]);
  return {
    status: "SIGNED", signed, runner_name: key.name, public_key: key.public_key, verified_at: now,
    stored_content: "AS_SIGNED", submitted_by,
  };
}

/** Notes on a signed attribution whether the content that will be stored is still what was signed. */
export function withStoredContent(attribution: ResultAttribution, stored: unknown): ResultAttribution {
  if (attribution.status !== "SIGNED") return attribution;
  const same = resultDigest(stored) === attribution.signed.envelope.result_digest;
  return { ...attribution, stored_content: same ? "AS_SIGNED" : "CHANGED_BY_REDACTION" };
}

/** The answer to a refused upload; other errors pass on. */
export function refusal(error: unknown): Response {
  if (error instanceof ResultRefused) return Response.json({ status: "REJECTED", errors: error.errors }, { status: error.status });
  return apiErrorResponse(error);
}
