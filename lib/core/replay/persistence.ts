/**
 * Replay Persistence Layer.
 *
 * Implements dual-mode persistence (File + Postgres) for ReplayResult,
 * ReplayPlan, ReplayEvents, and ReplayDivergences with file-mode parity.
 */

import { z } from "zod";
import { type ReplayResult, type ReplayPlan, replayResultSchema } from "./contracts";
import { recordCollection } from "@/lib/storage/recordCollection";

interface StoredReplay {
  plan?: ReplayPlan;
  result: ReplayResult;
}

/** `{ plan, result }`, or the bare result: without a plan, and in databases and files of earlier releases. */
const storedReplaySchema = z.preprocess(
  (value) => (value && typeof value === "object" && "result" in value ? value : { result: value }),
  z.object({ plan: z.custom<ReplayPlan>().optional(), result: replayResultSchema }),
) as unknown as z.ZodType<StoredReplay>;

const replays = recordCollection<StoredReplay>({
  dir: ["replays"],
  table: "ap_replay_runs",
  dataColumn: "result_data",
  key: ["replay_id"],
  schema: storedReplaySchema,
  dbData: (r) => (r.plan ? r : r.result),
  orderBy: "completed_at",
  columns: ({ result: r }) => ({
    replay_id: r.replay_id,
    source_run_id: r.source_run_id,
    status: r.status,
    mode: r.mode,
    deterministic_match: r.deterministic_match,
    steps_expected: r.steps_expected,
    steps_executed: r.steps_executed,
    boundaries_expected: r.boundaries_expected,
    boundaries_substituted: r.boundaries_substituted,
    live_calls_attempted: r.live_calls_attempted,
    live_calls_blocked: r.live_calls_blocked,
    started_at: r.started_at,
    completed_at: r.completed_at,
  }),
});

/** Saves a ReplayResult and, when given, the plan it executed. */
export const saveReplayResult = (result: ReplayResult, plan?: ReplayPlan): Promise<void> => replays.save({ plan, result });

export const replayLock = (replayId: string): string => replays.lockKey(replayId);

export async function getReplayResult(replayId: string): Promise<ReplayResult | null> {
  return (await replays.get({ replay_id: replayId }))?.result ?? null;
}

/** Lists the replays of one source run, newest first. */
export async function listReplaysForRun(sourceRunId: string): Promise<ReplayResult[]> {
  return (await replays.list({ source_run_id: sourceRunId })).map((replay) => replay.result);
}

export const deleteReplaysForRun = (sourceRunId: string): Promise<number> => replays.removeWhere({ source_run_id: sourceRunId });
