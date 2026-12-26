/**
 * Signed runner results (envelope version 1).
 *
 * A runner signs an envelope with its Ed25519 key. The envelope names what the
 * result is about and the digest of its content, so a signature cannot be
 * moved to another project, run, checkpoint, recording or result.
 *
 * A valid signature proves that the holder of a registered key signed exactly
 * this result for exactly this recording. It does not prove that the result is
 * true, nor that the runner or its machine was honest.
 *
 * Signed bytes: UTF-8 of "reeprov.runner-result.v1\n" followed by the
 * envelope as canonical JSON (object keys sorted, no white space).
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { canonicalJsonStringify, hashPayload } from "../capture/hashing";
import { resumeAdapterIdentitySchema } from "../contracts/lineage";
import type { RunArtifact } from "../contracts/runArtifact";

export const ENVELOPE_VERSION = 1;
const DOMAIN = "reeprov.runner-result.v1\n";

export const runnerResultTypeSchema = z.enum(["HOST_REPLAY", "HOST_FORK"]);
export type RunnerResultType = z.infer<typeof runnerResultTypeSchema>;

const id = z.string().min(1).max(300);

export const resultEnvelopeSchema = z.object({
  envelope_version: z.literal(ENVELOPE_VERSION),
  result_type: runnerResultTypeSchema,
  /** replay_id of a replay, run_id of a fork's child run. */
  result_id: id,
  project_id: id,
  run_id: id,
  experiment_id: id.nullable(),
  adapter: resumeAdapterIdentitySchema.pick({ adapter_id: true, adapter_version: true }).strict().nullable(),
  host_contract_version: id,
  /** `baselineFingerprint` of the recording that the runner used. */
  baseline_fingerprint: id,
  checkpoint_id: id.nullable(),
  /** `resultDigest` of the uploaded result. */
  result_digest: id,
  /** One-time nonce from POST /api/runs/{runId}/result-challenges. */
  challenge: id,
  issued_at: z.iso.datetime(),
  /** Fingerprint of the public key that verifies the signature. */
  key_id: id,
}).strict();
export type ResultEnvelope = z.infer<typeof resultEnvelopeSchema>;

export const signedEnvelopeSchema = z.object({ envelope: resultEnvelopeSchema, signature: z.string().min(1).max(200) }).strict();
export type SignedEnvelope = z.infer<typeof signedEnvelopeSchema>;

const signedBytes = (envelope: ResultEnvelope) => Buffer.from(DOMAIN + canonicalJsonStringify(envelope), "utf8");

/** Digest of a result as it travels: what JSON drops does not count. */
export const resultDigest = (result: unknown): string => hashPayload(JSON.parse(JSON.stringify(result)));

// ── Keys ────────────────────────────────────────────────────────────────────

function requireEd25519(key: KeyObject): KeyObject {
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`Runner keys are Ed25519 keys, not ${key.asymmetricKeyType ?? key.type}.`);
  return key;
}

/** Reads a public key, and refuses a private one instead of deriving the public half from it. */
export function readPublicKey(pem: string): KeyObject {
  if (pem.includes("PRIVATE KEY")) throw new Error("This is a private key. It must stay on the runner; send the public key.");
  return requireEd25519(createPublicKey(pem));
}

export const readPrivateKey = (pem: string): KeyObject => requireEd25519(createPrivateKey(pem));

/** "ed25519:" and the SHA-256 of the public key in SPKI DER form. */
export function keyFingerprint(key: KeyObject): string {
  const publicKey = key.type === "private" ? createPublicKey(key) : key;
  return `ed25519:${createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex")}`;
}

export const publicKeyPem = (key: KeyObject): string =>
  (key.type === "private" ? createPublicKey(key) : key).export({ type: "spki", format: "pem" }).toString();

export function generateRunnerKey(): { privateKeyPem: string; publicKeyPem: string; keyId: string } {
  const { privateKey } = generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: publicKeyPem(privateKey),
    keyId: keyFingerprint(privateKey),
  };
}

// ── Signatures ──────────────────────────────────────────────────────────────

export function signEnvelope(fields: Omit<ResultEnvelope, "envelope_version" | "key_id" | "issued_at">, privateKey: KeyObject): SignedEnvelope {
  const envelope = resultEnvelopeSchema.parse({
    ...fields, envelope_version: ENVELOPE_VERSION, issued_at: new Date().toISOString(), key_id: keyFingerprint(privateKey),
  });
  return { envelope, signature: sign(null, signedBytes(envelope), requireEd25519(privateKey)).toString("base64") };
}

export function verifyEnvelope(signed: SignedEnvelope, publicKey: KeyObject): boolean {
  try {
    return verify(null, signedBytes(signed.envelope), requireEd25519(publicKey), Buffer.from(signed.signature, "base64"));
  } catch {
    return false;
  }
}

// ── Binding to the recording ────────────────────────────────────────────────

/**
 * Identifies the recorded evidence that a replay or fork starts from: calls,
 * registered checkpoints, end and output. It uses stored hashes, so it is the
 * same whether large payloads are inline or referenced, and it does not change
 * when evaluations are added to the run.
 */
export function baselineFingerprint(run: RunArtifact): string {
  const boundaries = [...run.boundaries].sort((a, b) => (a.sequence_index ?? 0) - (b.sequence_index ?? 0));
  const output = run.evidence?.final_outcome?.payload;
  return hashPayload({
    project_id: run.identity.project_id ?? null,
    run_id: run.identity.run_id,
    status: run.execution.status,
    output: output === undefined ? null : hashPayload(output),
    boundaries: boundaries.map((b) => [
      b.boundary_id, b.sequence_index ?? 0, b.boundary_type, b.name, b.side_effect_class ?? null,
      b.content_hashes?.input_hash ?? b.input.hash ?? null,
      b.content_hashes?.output_hash ?? b.output?.hash ?? null,
      b.error?.code ?? null, b.error?.message ?? null,
    ]),
    checkpoints: run.checkpoints.filter((c) => c.capture_kind === "REGISTERED").map((c) => [
      c.checkpoint_id, c.state_hash ?? null, c.boundary_cursor ?? 0, c.resume_step_index ?? 0,
      c.resume_adapter?.adapter_id ?? null, c.resume_adapter?.adapter_version ?? null,
    ]),
  });
}
