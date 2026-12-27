import { NextRequest, NextResponse } from "next/server";
import {
  listReleaseEvidenceSnapshots,
  getReleaseEvidenceSnapshot,
  getReleaseEvidenceByVersion,
} from "@/lib/core/releases/persistence";
import { ReleaseEvidenceEngine } from "@/lib/core/releases/snapshot";
import { getRegressionBaseline, getRegressionGateResult } from "@/lib/core/regression/persistence";
import { GATE_EXIT_CODE, type RegressionGateResult } from "@/lib/core/contracts/regression";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { ApiError, apiErrorResponse } from "@/lib/api/errors";
import { readFields } from "@/lib/api/readJson";
import { decisionValidity } from "@/lib/core/regression/releaseGate";
import { withStoreTransaction } from "@/lib/storage/storeTransaction";

/** Never an invented snapshot id: a reader would take it for evidence. */
const NOT_RECORDED = "not_recorded";
const gatedRuns = (gate: RegressionGateResult): string[] => gate.bindings?.candidate.runs.map((r) => r.run_id) ?? [gate.candidate_run_id];

export async function GET(request: NextRequest) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_READ" });
    const { searchParams } = new URL(request.url);
    const releaseId = searchParams.get("id");
    const version = searchParams.get("version");
    const agentId = searchParams.get("agent_id");

    if (releaseId) {
      const snap = await getReleaseEvidenceSnapshot(releaseId);
      if (!snap) return NextResponse.json({ error: `Release evidence '${releaseId}' not found.` }, { status: 404 });
      return NextResponse.json({ releaseEvidence: snap });
    }

    if (version) {
      const snap = await getReleaseEvidenceByVersion(version);
      if (!snap) return NextResponse.json({ error: `Release version '${version}' not found.` }, { status: 404 });
      return NextResponse.json({ releaseEvidence: snap });
    }

    let releases = await listReleaseEvidenceSnapshots();
    if (agentId) {
      releases = releases.filter((r) => r.agent_id === agentId);
    }

    return NextResponse.json({ releases });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });
    const body = await readFields(request, {
      string: ["release_version", "agent_id", "candidate_run_id", "baseline_id", "gate_result_id", "capability_snapshot_id", "policy_snapshot_id", "git_sha", "approved_by"],
      boolean: ["persist"],
    });
    const {
      release_version,
      agent_id,
      candidate_run_id,
      baseline_id,
      gate_result_id,
      capability_snapshot_id,
      policy_snapshot_id,
      git_sha,
      approved_by,
      persist = true,
    } = body;

    if (!release_version || !agent_id || !baseline_id || !gate_result_id) {
      return NextResponse.json(
        {
          error:
            "release_version, agent_id, baseline_id, and gate_result_id are required",
        },
        { status: 400 }
      );
    }

    const baseline = await getRegressionBaseline(baseline_id);
    if (!baseline) return NextResponse.json({ error: `Baseline '${baseline_id}' not found.` }, { status: 404 });

    const gateResult = await getRegressionGateResult(gate_result_id);
    if (!gateResult) return NextResponse.json({ error: `Gate result '${gate_result_id}' not found.` }, { status: 404 });

    if (gateResult.baseline_id !== baseline_id) {
      throw new ApiError(409, "gate_mismatch", `Gate result '${gate_result_id}' was decided against another baseline.`, true);
    }
    if (candidate_run_id && !gatedRuns(gateResult).includes(candidate_run_id)) {
      throw new ApiError(409, "gate_mismatch", `Gate result '${gate_result_id}' did not judge run '${candidate_run_id}'.`, true);
    }

    // Nothing the decision was made from can change until the release is stored.
    const locks = [`baseline:${baseline_id}`, ...gatedRuns(gateResult), ...(gateResult.bindings?.baseline.runs.map((r) => r.run_id) ?? [])];
    const snapshot = await withStoreTransaction([...new Set(locks)].map((id) => `run:${id}`), async () => {
      const { current, changes } = await decisionValidity(gateResult);
      if (!current) {
        throw new ApiError(409, "gate_decision_outdated", `Gate result '${gate_result_id}' no longer applies: ${changes.join(" ")} Ask for a new decision.`, true);
      }
      return ReleaseEvidenceEngine.createSnapshot({
        projectId: baseline.project_id,
        releaseVersion: release_version,
        agentId: agent_id,
        gitSha: git_sha,
        configurationHash: gateResult.candidate_config_hash,
        capabilitySnapshotId: capability_snapshot_id ?? NOT_RECORDED,
        policySnapshotId: policy_snapshot_id ?? NOT_RECORDED,
        evalSuiteId: baseline.eval_suite_id,
        evalSuiteVersion: baseline.eval_suite_version,
        datasetId: baseline.dataset_id,
        datasetVersion: baseline.dataset_version,
        regressionGateResultId: gate_result_id,
        regressionGateStatus: gateResult.status,
        approvedBy: approved_by,
        status: GATE_EXIT_CODE[gateResult.status] === 0 ? "CANDIDATE" : "REJECTED",
        persist,
      });
    });

    return NextResponse.json({ releaseEvidence: snapshot }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

