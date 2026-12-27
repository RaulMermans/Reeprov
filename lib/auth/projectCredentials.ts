/**
 * Credentials for one project: a read-only key for an application that shows
 * reliability information, a runner key for replays and forks, and a gate key
 * for the pipeline that asks whether a candidate may be released.
 *
 * They authenticate a request. They are not signing keys: who may send a
 * result and who produced it are separate questions (see core/attestation).
 * Like ingest keys, only a hash is stored and the key is shown once.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { hashIngestKey } from "@/lib/integrations/ingestKey";
import { recordCollection } from "@/lib/storage/recordCollection";

export const credentialScopeSchema = z.enum([
  /** Status, evaluations, replay eligibility and verdicts. No recorded content. */
  "runs:read",
  /** Recorded inputs, outputs, state and free text. */
  "content:read",
  /** Submit replay and fork results. */
  "results:write",
  /** Evaluate the project's runs and ask for gate decisions. Not approve baselines, nor change suites, datasets or policies. */
  "evaluations:write",
]);
export type CredentialScope = z.infer<typeof credentialScopeSchema>;
export const credentialRoleSchema = z.enum(["read", "runner", "gate"]);
export type CredentialRole = z.infer<typeof credentialRoleSchema>;

const PREFIX: Record<CredentialRole, string> = { read: "ree_read_", runner: "ree_run_", gate: "ree_gate_" };
export const isProjectCredential = (key: string | null | undefined): boolean =>
  Boolean(key && Object.values(PREFIX).some((prefix) => key.startsWith(prefix)));

const credentialSchema = z.object({
  credential_id: z.string(),
  project_id: z.string(),
  role: credentialRoleSchema,
  scopes: z.array(credentialScopeSchema),
  label: z.string(),
  key_hash: z.string(),
  preview: z.string(),
  created_at: z.string(),
  expires_at: z.string().optional(),
  revoked_at: z.string().optional(),
});
export type ProjectCredential = z.infer<typeof credentialSchema>;
export type PublicCredential = Omit<ProjectCredential, "key_hash">;

const credentials = recordCollection<ProjectCredential>({
  dir: ["access", "credentials"],
  table: "ap_project_credentials",
  dataColumn: "credential_data",
  key: ["credential_id"],
  schema: credentialSchema,
  orderBy: "created_at",
  columns: (c) => ({ credential_id: c.credential_id, project_id: c.project_id, key_hash: c.key_hash, created_at: c.created_at }),
});

export const credentialLock = (credentialId: string): string => credentials.lockKey(credentialId);

const withoutHash = ({ key_hash: _hash, ...rest }: ProjectCredential): PublicCredential => rest;
const usable = (c: ProjectCredential) => !c.revoked_at && (!c.expires_at || Date.parse(c.expires_at) > Date.now());

export async function issueCredential(input: {
  projectId: string; role: CredentialRole; label: string; includeContent?: boolean; expiresAt?: string;
}): Promise<{ credential: PublicCredential; key: string }> {
  const key = `${PREFIX[input.role]}${randomBytes(24).toString("hex")}`;
  const credential: ProjectCredential = {
    credential_id: `cred_${randomUUID()}`,
    project_id: input.projectId,
    role: input.role,
    scopes: input.role === "runner" ? ["runs:read", "content:read", "results:write"]
      : [...(input.role === "gate" ? ["runs:read" as const, "evaluations:write" as const] : ["runs:read" as const]), ...(input.includeContent ? ["content:read" as const] : [])],
    label: input.label,
    key_hash: hashIngestKey(key),
    preview: `${PREFIX[input.role]}...${key.slice(-6)}`,
    created_at: new Date().toISOString(),
    expires_at: input.expiresAt,
  };
  await credentials.save(credential);
  return { credential: withoutHash(credential), key };
}

/** Read from the store on every request, so a revocation on one server counts on all. */
export async function findCredential(rawKey: string): Promise<ProjectCredential | null> {
  const key_hash = hashIngestKey(rawKey);
  const found = (await credentials.list({ key_hash })).find((c) => c.key_hash === key_hash);
  return found && usable(found) ? found : null;
}

export async function credentialStillValid(credentialId: string): Promise<boolean> {
  const credential = await credentials.get({ credential_id: credentialId });
  return credential !== null && usable(credential);
}

export const listCredentials = async (projectId: string): Promise<PublicCredential[]> =>
  (await credentials.list({ project_id: projectId })).map(withoutHash);

export async function revokeCredential(projectId: string, credentialId: string): Promise<PublicCredential | null> {
  return credentials.change([credentialId], async () => {
    const credential = await credentials.get({ credential_id: credentialId });
    if (!credential || credential.project_id !== projectId) return null;
    if (credential.revoked_at) return withoutHash(credential);
    const revoked = { ...credential, revoked_at: new Date().toISOString() };
    await credentials.save(revoked);
    return withoutHash(revoked);
  });
}

export const deleteProjectCredentials = (projectId: string): Promise<number> => credentials.removeWhere({ project_id: projectId });
