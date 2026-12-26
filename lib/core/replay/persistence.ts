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

/** Files hold `{ plan, result }`; the database column and the oldest files hold the bare result. */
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
  dbData: (r) => r.result,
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
  children: async (sql, { plan, result }) => {
    if (plan) await sql`UPDATE ap_replay_runs SET plan_data = ${sql.json(plan as never)} WHERE replay_id = ${result.replay_id}`;
    for (const evt of result.replay_events) {
      await sql`
        INSERT INTO ap_replay_events (event_id, replay_id, source_run_id, event_type, step_id, boundary_id, timestamp, data)
        VALUES (${evt.event_id}, ${evt.replay_id}, ${evt.source_run_id}, ${evt.event_type}, ${evt.step_id ?? null},
          ${evt.boundary_id ?? null}, ${evt.timestamp}, ${evt.data ? sql.json(evt.data as never) : null})
        ON CONFLICT (event_id) DO NOTHING
      `;
    }
    for (const div of result.divergences) {
      await sql`
        INSERT INTO ap_replay_divergences (
          divergence_id, replay_id, source_run_id, divergence_type, step_index, boundary_sequence,
          severity, message, expected, actual, timestamp
        ) VALUES (
          ${div.divergence_id}, ${div.replay_id}, ${div.source_run_id}, ${div.divergence_type}, ${div.step_index ?? null},
          ${div.boundary_sequence ?? null}, ${div.severity}, ${div.message}, ${sql.json((div.expected ?? null) as never)},
          ${sql.json((div.actual ?? null) as never)}, ${div.timestamp}
        )
        ON CONFLICT (divergence_id) DO NOTHING
      `;
    }
  },
});

/** Saves a ReplayResult and, when given, the plan it executed. */
export const saveReplayResult = (result: ReplayResult, plan?: ReplayPlan): Promise<void> => replays.save({ plan, result });

export async function getReplayResult(replayId: string): Promise<ReplayResult | null> {
  return (await replays.get({ replay_id: replayId }))?.result ?? null;
}

/** Lists the replays of one source run, newest first. */
export async function listReplaysForRun(sourceRunId: string): Promise<ReplayResult[]> {
  return (await replays.list({ source_run_id: sourceRunId })).map((replay) => replay.result);
}

export const deleteReplaysForRun = (sourceRunId: string): Promise<number> => replays.removeWhere({ source_run_id: sourceRunId });
