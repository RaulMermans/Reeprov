/** Registered runner keys and one-time result challenges, per project. */

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ApiError, invalidRequest } from "@/lib/api/errors";
import { recordCollection } from "@/lib/storage/recordCollection";
import { hashPayload } from "../capture/hashing";
import { keyFingerprint, publicKeyPem, readPublicKey } from "./envelope";

// ── Runner keys ─────────────────────────────────────────────────────────────

export const revocationReasonSchema = z.enum(["ROTATED", "RETIRED", "COMPROMISED"]);
export type RevocationReason = z.infer<typeof revocationReasonSchema>;

const runnerKeySchema = z.object({
  registration_id: z.string(),
  project_id: z.string(),
  key_id: z.string(),
  name: z.string(),
  public_key: z.string(),
  created_at: z.string(),
  revoked_at: z.string().optional(),
  revocation_reason: revocationReasonSchema.optional(),
  replaced_by: z.string().optional(),
});
export type RunnerKey = z.infer<typeof runnerKeySchema>;

const keys = recordCollection<RunnerKey>({
  dir: ["access", "runner-keys"],
  table: "ap_runner_keys",
  dataColumn: "key_data",
  key: ["registration_id"],
  schema: runnerKeySchema,
  orderBy: "created_at",
  columns: (k) => ({ registration_id: k.registration_id, project_id: k.project_id, key_id: k.key_id, created_at: k.created_at }),
});

/** One registration per project and key, so that a revoked key cannot come back under a new record. */
export const registrationId = (projectId: string, keyId: string) => `rk_${hashPayload([projectId, keyId]).replace(/[^a-f0-9]/g, "").slice(-32)}`;

export const runnerKeyLock = (projectId: string, keyId: string): string => keys.lockKey(registrationId(projectId, keyId));

export const findRunnerKey = (projectId: string, keyId: string): Promise<RunnerKey | null> =>
  keys.get({ registration_id: registrationId(projectId, keyId) });

export const listRunnerKeys = (projectId: string): Promise<RunnerKey[]> => keys.list({ project_id: projectId });

export async function registerRunnerKey(input: { projectId: string; name: string; publicKey: string; replaces?: string }): Promise<RunnerKey> {
  let pem: string;
  let keyId: string;
  try {
    const key = readPublicKey(input.publicKey);
    pem = publicKeyPem(key);
    keyId = keyFingerprint(key);
  } catch (error) {
    // The parser's own message can quote the input.
    throw invalidRequest(input.publicKey.includes("PRIVATE KEY") ? (error as Error).message : "public_key must be an Ed25519 public key in PEM (SPKI) form.");
  }
  if (input.replaces === keyId) throw invalidRequest("A key cannot replace itself.");
  const registration_id = registrationId(input.projectId, keyId);
  return keys.change([registration_id, ...(input.replaces ? [registrationId(input.projectId, input.replaces)] : [])], async () => {
    const known = await keys.get({ registration_id });
    if (known?.revoked_at) throw new ApiError(409, "runner_key_revoked", "This key was revoked for this project. Create a new key.", true);
    const replaced = input.replaces ? await findRunnerKey(input.projectId, input.replaces) : null;
    if (input.replaces && !replaced) throw new ApiError(404, "runner_key_not_found", `Key ${input.replaces} is not registered for this project.`, true);
    const now = new Date().toISOString();
    const key = known ?? { registration_id, project_id: input.projectId, key_id: keyId, name: input.name, public_key: pem, created_at: now };
    if (!known) await keys.save(key);
    if (replaced && !replaced.revoked_at) await keys.save({ ...replaced, revoked_at: now, revocation_reason: "ROTATED", replaced_by: keyId });
    return key;
  });
}

export async function revokeRunnerKey(projectId: string, keyId: string, reason: RevocationReason): Promise<RunnerKey | null> {
  const id = registrationId(projectId, keyId);
  return keys.change([id], async () => {
    const key = await keys.get({ registration_id: id });
    // A key first retired and later found to be compromised must show the latter.
    if (!key || (key.revoked_at && !(reason === "COMPROMISED" && key.revocation_reason !== "COMPROMISED"))) return key;
    const revoked = { ...key, revoked_at: key.revoked_at ?? new Date().toISOString(), revocation_reason: reason };
    await keys.save(revoked);
    return revoked;
  });
}

// ── Challenges ──────────────────────────────────────────────────────────────

export const CHALLENGE_TTL_MS = 15 * 60_000;

const challengeSchema = z.object({
  nonce: z.string(),
  project_id: z.string(),
  run_id: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  used_by: z.string().optional(),
});
type Challenge = z.infer<typeof challengeSchema>;

const challenges = recordCollection<Challenge>({
  dir: ["access", "challenges"],
  table: "ap_result_challenges",
  dataColumn: "challenge_data",
  key: ["nonce"],
  schema: challengeSchema,
  orderBy: "expires_at",
  columns: (c) => ({ nonce: c.nonce, project_id: c.project_id, run_id: c.run_id, expires_at: c.expires_at }),
});

export const challengeLock = (nonce: string): string => challenges.lockKey(nonce);

export async function issueChallenge(projectId: string, runId: string): Promise<{ challenge: string; expires_at: string }> {
  const now = Date.now();
  // An expired nonce is refused whether it is stored or not.
  await challenges.forget((c) => c.run_id === runId && Date.parse(c.expires_at) < now, { run_id: runId });
  const challenge: Challenge = {
    nonce: randomBytes(24).toString("base64url"),
    project_id: projectId,
    run_id: runId,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + CHALLENGE_TTL_MS).toISOString(),
  };
  await challenges.save(challenge);
  return { challenge: challenge.nonce, expires_at: challenge.expires_at };
}

/** Uses up a challenge. Returns why it cannot be used, or null. Call it in the transaction that stores the result. */
export async function consumeChallenge(nonce: string, projectId: string, runId: string, resultId: string): Promise<string | null> {
  const challenge = await challenges.get({ nonce });
  if (!challenge || challenge.project_id !== projectId || challenge.run_id !== runId) return "CHALLENGE_UNKNOWN: this server did not issue the challenge for this run, or it expired.";
  if (challenge.used_by) return "CHALLENGE_USED: the challenge was used for another result. Request a new one.";
  if (Date.parse(challenge.expires_at) < Date.now()) return "CHALLENGE_EXPIRED: request a new challenge and sign again.";
  await challenges.save({ ...challenge, used_by: resultId });
  return null;
}

// ── Deletion ────────────────────────────────────────────────────────────────

export const deleteRunChallenges = (runId: string): Promise<number> => challenges.forget(() => true, { run_id: runId });
export const deleteProjectRunnerKeys = (projectId: string): Promise<number> => keys.removeWhere({ project_id: projectId });
