/**
 * The frozen divergence corpus. Expected results were written down before the
 * engine ran on them. They describe the first observable difference, not a cause.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReeprovClient, createCapturingDependencies } from "@/packages/client-typescript/src/index";
import { hashPayload } from "@/lib/core/capture/hashing";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { runArtifactSchema, type RunArtifact } from "@/lib/core/contracts/runArtifact";
import { runHostReplay } from "@/lib/core/external/hostRunner";
import { replayClaimErrors } from "@/lib/core/external/uploadValidation";
import { startInProcessReeprov, INGEST_KEY, type InProcessReeprov } from "../s13/inProcessReeprov";
import { fixtureShape } from "../helpers/goldenFixture";
import { BASELINE, LIVE, corpusHost, type Call, type Program } from "./corpusHost";

interface Expected { status: string; first: { type: string; sequence?: number; step?: number; recorded_later_at?: number } | null; reason?: string }
interface Case {
  id: string; change: string; control?: boolean; blind_spot?: boolean; checkpoint?: string; expected: Expected;
  host?: Array<{ calls?: string; set?: string; output?: Record<string, unknown>; version?: string; to?: unknown }>;
  recording?: Array<{ result?: number; to?: unknown; keep_hash?: boolean; drop_result?: number; redact_input?: number; cut_at?: number }>;
}

const directory = resolve(process.cwd(), "tests/fixtures/divergence-corpus");
const { cases } = JSON.parse(readFileSync(`${directory}/cases.json`, "utf8")) as { cases: Case[] };
let recording: RunArtifact;
let srv: InProcessReeprov;

async function capture(): Promise<RunArtifact> {
  const host = corpusHost(BASELINE);
  const client = new ReeprovClient({ url: "http://reeprov.test", ingestKey: INGEST_KEY, projectId: "corpus", workflowId: "transfer", failOpen: false });
  const { run_id } = await client.startRun({ summary: "Divergence corpus", run_id: "run_divergence_corpus" });
  const register = (checkpoint_id: string, step: number, after: boolean, state: Record<string, unknown>) => client.registerCheckpoint({
    run_id, checkpoint_id, step_id: host.steps[step]!, step_index: step, position: after ? "AFTER_STEP" : "BEFORE_STEP",
    resume_step_index: after ? step + 1 : step, state, adapter: host.identity,
  });
  const state = host.initialState({});
  await register("start", 0, false, state);
  const { output } = await host.run({
    state, fromStepIndex: 0, deps: createCapturingDependencies(client, run_id, LIVE),
    hooks: { onStepComplete: async (i, id, after) => { if (id === "fetch" || id === "decide") await register(`after_${id}`, i, true, after); } },
  });
  await client.completeRun({ run_id, summary: "approved", output });
  return (await getCanonicalRun(run_id))!;
}

function edited(test: Case): { program: Program; source: RunArtifact } {
  const program = structuredClone(BASELINE);
  for (const edit of test.host ?? []) {
    if (edit.calls) program.steps.find((s) => s.id === edit.calls)!.calls = edit.to as Call[];
    if (edit.set) program.steps.find((s) => s.id === edit.set)!.set = edit.to as Record<string, unknown>;
    if (edit.output) program.output = edit.output;
    if (edit.version) program.version = edit.version;
  }
  const source = structuredClone(recording);
  for (const edit of test.recording ?? []) {
    if (edit.result !== undefined) {
      const boundary = source.boundaries[edit.result]!;
      boundary.output!.content = edit.to;
      if (!edit.keep_hash) {
        boundary.output!.hash = hashPayload(edit.to);
        if (boundary.content_hashes) boundary.content_hashes.output_hash = hashPayload(edit.to);
      }
    }
    if (edit.drop_result !== undefined) {
      const output = source.boundaries[edit.drop_result]!.output!;
      delete output.content;
      delete output.content_ref;
    }
    if (edit.redact_input !== undefined) source.boundaries[edit.redact_input]!.input.redaction_status = "redacted";
    if (edit.cut_at !== undefined) {
      source.boundaries = source.boundaries.slice(0, edit.cut_at);
      const kept = new Set(source.boundaries.map((b) => b.boundary_id));
      source.trajectory = source.trajectory.filter((s) => (s.boundary_ids ?? []).every((id) => kept.has(id)));
      source.execution.status = "running";
      delete source.evidence;
    }
  }
  return { program, source };
}

const observed = new Map<string, Expected>();

beforeAll(async () => {
  srv = await startInProcessReeprov();
  const fresh = await capture();
  const file = `${directory}/recording.json`;
  if (process.env.REEPROV_WRITE_FIXTURES === "1") writeFileSync(file, `${JSON.stringify(fresh, null, 2)}\n`);
  recording = runArtifactSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  expect(fixtureShape(fresh)).toEqual(fixtureShape(recording));
});
afterAll(() => srv.restore());

describe("divergence corpus", () => {
  it.each(cases.map((c) => [c.id, c] as const))("%s", async (_id, test) => {
    const { program, source } = edited(test);
    const replay = await runHostReplay({ source, adapter: corpusHost(program), checkpointId: test.checkpoint });
    const first = replay.divergences[0];
    const later = (first?.actual as { requestedCallRecordedAt?: number } | undefined)?.requestedCallRecordedAt;
    const actual: Expected = {
      status: replay.status,
      first: first
        ? {
            type: first.divergence_type,
            ...(first.boundary_sequence !== undefined ? { sequence: first.boundary_sequence } : {}),
            ...(first.step_index !== undefined ? { step: first.step_index } : {}),
            ...(later !== undefined ? { recorded_later_at: later } : {}),
          }
        : null,
    };
    observed.set(test.id, actual);
    const { reason, ...expected } = test.expected;
    expect(actual).toEqual(expected);
    if (reason) expect(replay.limitations.join("\n")).toContain(reason);
    // Only a match may be called verified, and the server accepts exactly what the runner reports.
    expect(replay.verification === "VERIFIED").toBe(expected.status === "MATCHED");
    expect(replay.live_calls_attempted).toBe(test.id === "live-network" ? 1 : 0);
    expect(replayClaimErrors(replay, source)).toEqual([]);
  });

  it("reports accuracy, false alarms and blind spots", () => {
    const count = (list: Case[], hit: (c: Case) => boolean) => `${list.filter(hit).length}/${list.length}`;
    const changed = cases.filter((c) => !c.control && !c.blind_spot);
    const report = {
      classified_as_expected: count(changed, (c) => observed.get(c.id)?.first?.type === c.expected.first?.type && observed.get(c.id)?.status === c.expected.status),
      located_as_expected: count(changed, (c) => JSON.stringify(observed.get(c.id)?.first) === JSON.stringify(c.expected.first)),
      false_alarms: count(cases.filter((c) => c.control), (c) => observed.get(c.id)?.status !== "MATCHED"),
      known_blind_spots: cases.filter((c) => c.blind_spot).map((c) => c.id),
    };
    expect(report).toEqual({ classified_as_expected: "23/23", located_as_expected: "23/23", false_alarms: "0/4", known_blind_spots: ["changed-late-state"] });
  });
});
