/**
 * Release Evidence Persistence Engine.
 *
 * Implements dual-mode persistence (File + Postgres) for:
 * - ReleaseEvidenceSnapshot (immutable once created)
 *
 * Directory layout:
 * .reeprov/releases/
 */

import { type ReleaseEvidenceSnapshot, releaseEvidenceSnapshotSchema } from "../contracts/releaseEvidence";
import { recordCollection } from "@/lib/storage/recordCollection";

const releases = recordCollection<ReleaseEvidenceSnapshot>({
  dir: ["releases"],
  table: "ap_release_evidence",
  dataColumn: "snapshot_data",
  key: ["release_evidence_id"],
  schema: releaseEvidenceSnapshotSchema,
  orderBy: "created_at",
  columns: (r) => ({
    release_evidence_id: r.release_evidence_id,
    project_id: r.project_id,
    release_version: r.release_version,
    git_sha: r.git_sha,
    agent_id: r.agent_id,
    configuration_hash: r.configuration_hash,
    capability_snapshot_id: r.capability_snapshot_id,
    policy_snapshot_id: r.policy_snapshot_id,
    eval_suite_id: r.eval_suite_id,
    eval_suite_version: r.eval_suite_version,
    regression_gate_result_id: r.regression_gate_result_id,
    regression_gate_status: r.regression_gate_status,
    status: r.status,
    evidence_hash: r.evidence_hash,
    created_at: r.created_at,
  }),
});

export const saveReleaseEvidenceSnapshot = (snapshot: ReleaseEvidenceSnapshot): Promise<void> => releases.save(snapshot);
export const getReleaseEvidenceSnapshot = (id: string): Promise<ReleaseEvidenceSnapshot | null> => releases.get({ release_evidence_id: id });
export const listReleaseEvidenceSnapshots = (projectId?: string): Promise<ReleaseEvidenceSnapshot[]> => releases.list({ project_id: projectId });

export async function getReleaseEvidenceByVersion(version: string): Promise<ReleaseEvidenceSnapshot | null> {
  return (await releases.list({ release_version: version }))[0] ?? null;
}

export const deleteProjectReleases = (projectId: string): Promise<number> => releases.removeWhere({ project_id: projectId });
