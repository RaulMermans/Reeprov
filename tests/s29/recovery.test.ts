/** Interrupted runs, damaged records, deletion and clean-up. On files and PostgreSQL. */
import { readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as canonical } from "@/app/api/runs/[runId]/canonical/route";
import { GET as eligibility } from "@/app/api/runs/[runId]/replay-eligibility/route";
import { GET as reliability } from "@/app/api/runs/[runId]/reliability/route";
import { POST as complete } from "@/app/api/runs/complete/route";
import { POST as fail } from "@/app/api/runs/fail/route";
import { POST as start } from "@/app/api/runs/start/route";
import { POST as boundaries } from "@/app/api/traces/boundaries/route";
import { POST as events } from "@/app/api/traces/events/route";
import { POST as gate } from "@/app/api/regressions/gate/route";
import { POST as evaluate } from "@/app/api/evals/runs/route";
import { FileContentStore, getContentStore } from "@/lib/core/capture/contentStore";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { saveEvalSuite } from "@/lib/core/evals/persistence";
import { getReplayResult } from "@/lib/core/replay/persistence";
import { getDb } from "@/lib/db/client";
import { getRunStore } from "@/lib/db/getStores";
import { ProjectDeletionManager } from "@/lib/projects/projectDelete";
import { fileKey } from "@/lib/storage/fileKey";
import { collectGarbage, quarantineRun, verifyStore } from "@/lib/storage/maintenance";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { suite } from "../s26/helpers";
import { answer, backends, context, newProject, OWNER, recordRun, replayOf, request, signReplay, startBackend, stopBackend, unavailable, unique, uploadReplay, type TestProject } from "./helpers";

const AT = "2026-01-01T00:00:00.000Z";
const large = (tag: string) => ({ tag, text: "x".repeat(8_000) });

describe.each(backends)("evidence that survives trouble, on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let project: TestProject;

  beforeEach(async () => {
    if (unavailable(postgres)) return;
    process.env["FORCE_FILE_STORE"] = "1";
    server = await startBackend(postgres);
    project = await newProject();
  });
  afterEach(async () => {
    delete process.env["FORCE_FILE_STORE"];
    if (!unavailable(postgres)) await stopBackend(server, postgres);
  });

  const send = async (handler: (r: Request) => Promise<Response>, body: unknown) => answer(await handler(request("/x", project.ingestKey, body)));
  const begin = async (run_id = unique("run_recovery")) => {
    expect((await send(start, { run_id, project_id: project.id, project_name: project.id, workflow_id: "w", summary: "s", started_at: AT })).status).toBeLessThan(300);
    return run_id;
  };
  const event = (run_id: string, event_id: string, second: number, more = {}) => ({
    event_id, run_id, workflow_id: "w", timestamp: new Date(Date.parse(AT) + second * 1000).toISOString(), event_type: "node_completed", node_id: event_id, status: "completed", ...more,
  });
  const call = (run_id: string, boundary_id: string, output: unknown = { ok: true }) => ({ run_id, boundary_id, boundary_type: "tool_call", name: "t", input: {}, output });
  const seen = async (runId: string) => (await answer(await reliability(request("/x", OWNER), context(runId)))).body as unknown as {
    status: string; evidence: { state: string; usable: boolean; events: number; boundaries: number; code?: string };
  };
  const steps = async (runId: string) => (await getCanonicalRun(runId))!.trajectory.map((s) => s.step_id);

  // ── Interrupted runs ──────────────────────────────────────────────────────

  only("keeps the events of an agent that died, and never says that the run ended", async () => {
    const runId = await begin();
    expect((await send(events, { events: [event(runId, "a", 1), event(runId, "b", 2)] })).status).toBe(200);
    expect(await steps(runId)).toEqual(expect.arrayContaining(["a", "b"]));
    expect(await seen(runId)).toMatchObject({ status: "running", evidence: { state: "UNFINISHED", usable: true } });
    const plan = (await answer(await eligibility(request("/x", OWNER), context(runId)))).body as unknown as { host_replay: string; limitations: string[] };
    expect(JSON.stringify(plan)).toContain("running");
    expect((await getCanonicalRun(runId))!.execution.completed_at).toBeUndefined();
  });

  only("takes late, repeated and unordered events once each", async () => {
    const runId = await begin();
    await send(events, { events: [event(runId, "third", 3)] });
    await send(events, { events: [event(runId, "first", 1), event(runId, "third", 3)] });
    expect((await send(complete, { run_id: runId, summary: "done", completed_at: new Date(Date.parse(AT) + 9000).toISOString() })).status).toBe(200);
    await send(events, { events: [event(runId, "second", 2), event(runId, "first", 1)] }); // after the end
    const ids = await steps(runId);
    for (const id of ["first", "second", "third"]) expect(ids.filter((i) => i === id), id).toHaveLength(1);
    expect((await seen(runId)).evidence.state).toBe("FINISHED");
  });

  only("stores the valid records of a batch, names the others, and stores no payload of a refused one", async () => {
    const runId = await begin();
    await send(boundaries, { boundaries: [call(runId, "one")] });
    const conflicting = call(runId, "one", large("refused"));
    const result = await send(boundaries, { boundaries: [call(runId, "two", large("kept")), conflicting] });
    expect(result.status).toBe(207);
    expect((await getCanonicalRun(runId))!.boundaries.map((b) => b.boundary_id)).toEqual(["one", "two"]);
    const { hashPayload } = await import("@/lib/core/capture/hashing");
    expect(await getContentStore().has(hashPayload(large("refused")))).toBe(false);
  });

  only("knows a repeated call although the client gave it no sequence", async () => {
    const runId = await begin();
    const batch = { boundaries: [call(runId, "one", large(runId)), call(runId, "two")] };
    await send(boundaries, batch);
    const again = await send(boundaries, batch); // the first answer was lost
    expect([again.status, (again.body as unknown as { duplicates: number }).duplicates]).toEqual([200, 2]);
    expect((await getCanonicalRun(runId))!.boundaries.map((b) => b.sequence_index)).toEqual([0, 1]);
  });

  only("keeps the first outcome when completion is retried, or another one arrives", async () => {
    const runId = await begin();
    const done = { run_id: runId, summary: "done", output: { answer: 1 } };
    expect((await send(complete, done)).status).toBe(200);
    expect((await send(complete, done)).status).toBeLessThan(300);
    const before = (await getCanonicalRun(runId))!;
    await send(complete, { run_id: runId, summary: "other", output: { answer: 2 } });
    await send(fail, { run_id: runId, error_summary: "late failure" });
    const after = (await getCanonicalRun(runId))!;
    expect(after.evidence?.final_outcome?.payload).toEqual({ answer: 1 });
    expect(after.execution.status).toBe(before.execution.status);
  });

  only("keeps the evidence of an explicit failure", async () => {
    const runId = await begin();
    await send(events, { events: [event(runId, "a", 1)] });
    expect((await send(fail, { run_id: runId, error_summary: "broke" })).status).toBe(200);
    expect(await steps(runId)).toContain("a");
    expect(await seen(runId)).toMatchObject({ status: "failed", evidence: { state: "FINISHED" } });
  });

  // ── Damage ────────────────────────────────────────────────────────────────

  const damage = async (runId: string) => {
    if (postgres) {
      await getDb()`UPDATE ap_canonical_runs SET artifact_data = to_jsonb(replace(artifact_data #>> '{}', '"completed"', '"failed"')) WHERE run_id = ${runId}`;
      return;
    }
    const path = join(server.storeDir, "runs", `${fileKey(runId)}.canonical.json`);
    await writeFile(path, (await readFile(path, "utf8")).slice(0, -40));
  };

  only("answers with an integrity error for a damaged record, and lets it qualify for nothing", async () => {
    const run = await recordRun(project);
    const runId = run.identity.run_id;
    const replay = await replayOf(run);
    const signed = await signReplay(project, run, replay);
    await saveEvalSuite(suite("s29-suite"));
    await damage(runId);

    await expect(getCanonicalRun(runId)).rejects.toMatchObject({ error: "evidence_corrupted" });
    for (const get of [canonical, eligibility]) {
      const response = await answer(await get(request("/x", OWNER), context(runId)));
      expect([response.status, (response.body as unknown as { error: string }).error]).toEqual([409, "evidence_corrupted"]);
    }
    expect((await seen(runId)).evidence).toMatchObject({ state: "DAMAGED", usable: false, code: "evidence_corrupted" });
    expect((await uploadReplay(runId, replay, signed)).status).toBe(409);
    expect(await getReplayResult(replay.replay_id)).toBeNull();
    expect((await evaluate(request("/x", OWNER, { run_id: runId, suite_id: "s29-suite", suite_version: 1 }))).status).toBe(409);
    // New evidence must not replace the damaged record with a poorer one.
    expect((await send(events, { events: [event(runId, "late", 5)] })).status).toBeGreaterThanOrEqual(400);
    await expect(getCanonicalRun(runId)).rejects.toMatchObject({ error: "evidence_corrupted" });

    expect((await verifyStore()).problems).toContainEqual(expect.objectContaining({ kind: "DAMAGED_RECORD", run_id: runId }));
    await quarantineRun(runId);
    expect((await verifyStore()).problems.filter((p) => p.run_id === runId)).toEqual([]);
    const plan = (await answer(await eligibility(request("/x", OWNER), context(runId)))).body as unknown as { host_replay: string };
    expect(plan.host_replay).toBe("UNSUPPORTED");
    await expect(quarantineRun(runId)).rejects.toThrow();
  });

  only("does not let a gate use a damaged run", async () => {
    const run = await recordRun(project);
    await damage(run.identity.run_id);
    const response = await gate(request("/x", OWNER, { baseline_id: "none", candidate_run_id: run.identity.run_id }));
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  only("notices a damaged and a missing payload", async () => {
    const runId = await begin();
    await send(boundaries, { boundaries: [call(runId, "big", large(runId))] });
    const ref = (await getCanonicalRun(runId))!.boundaries[0]!.output!.content_ref!;
    const hash = ref.slice(5);
    const files = new FileContentStore();
    if (postgres) await getDb()`UPDATE ap_content_blobs SET content = 'other' WHERE hash = ${hash}`;
    else await writeFile(files.path(hash), JSON.stringify({ hash, content: "other", sizeBytes: 5, mimeType: "x", createdAt: AT }));
    expect(await getContentStore().get(ref)).toBeNull();
    expect((await verifyStore()).problems).toContainEqual(expect.objectContaining({ kind: "DAMAGED_PAYLOAD", where: hash }));
    if (postgres) await getDb()`DELETE FROM ap_content_blobs WHERE hash = ${hash}`;
    else await rm(files.path(hash));
    expect((await verifyStore()).problems).toContainEqual(expect.objectContaining({ kind: "MISSING_PAYLOAD", run_id: runId }));
    // Capturing the same content again repairs it.
    await send(boundaries, { boundaries: [call(await begin(), "big", large(runId))] });
    expect(await getContentStore().get(ref)).not.toBeNull();
  });

  // ── Clean-up ──────────────────────────────────────────────────────────────

  only("deletes only payloads that nothing names, and only when told to", async () => {
    const runId = await begin();
    await send(boundaries, { boundaries: [call(runId, "big", large(runId))] });
    const used = (await getCanonicalRun(runId))!.boundaries[0]!.output!.content_ref!.slice(5);
    const { hash: orphan } = await getContentStore().put(JSON.stringify(large(`orphan ${runId}`)));

    expect((await collectGarbage({ apply: true })).unreferenced_payloads).not.toContain(orphan); // too young
    const plan = await collectGarbage({ minAgeMs: 0 });
    expect(plan).toMatchObject({ applied: false });
    expect(plan.unreferenced_payloads).toContain(orphan);
    expect(plan.unreferenced_payloads).not.toContain(used);
    expect(await getContentStore().has(orphan)).toBe(true);
    await collectGarbage({ apply: true, minAgeMs: 0 });
    expect(await getContentStore().has(orphan)).toBe(false);
    expect(await getContentStore().has(used)).toBe(true);
  });

  only("keeps a payload that only a damaged or quarantined run names", async () => {
    const runId = await begin();
    await send(boundaries, { boundaries: [call(runId, "big", large(runId))] });
    const hash = (await getCanonicalRun(runId))!.boundaries[0]!.output!.content_ref!.slice(5);
    await damage(runId);
    expect((await collectGarbage({ minAgeMs: 0 })).unreferenced_payloads).not.toContain(hash);
    await quarantineRun(runId);
    expect((await collectGarbage({ minAgeMs: 0 })).unreferenced_payloads).not.toContain(hash);
  });

  only("leaves nothing of a deleted project, also when a run in it was damaged", async () => {
    const run = await recordRun(project);
    const runId = run.identity.run_id;
    await uploadReplay(runId, await replayOf(run));
    await damage(runId);
    await ProjectDeletionManager.confirmDelete(project.id, project.id);
    expect(await getCanonicalRun(runId)).toBeNull();
    expect(await getRunStore().getRun(runId)).toBeNull();
    if (postgres) {
      const tables = await getDb()`SELECT table_name AS name FROM information_schema.columns WHERE column_name = 'run_id' AND table_schema = 'public'`;
      for (const { name } of tables) expect((await getDb()`SELECT 1 FROM ${getDb()(String(name))} WHERE run_id = ${runId}`).length, String(name)).toBe(0);
    }
    const left: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if ((await readFile(path, "utf8")).includes(runId)) left.push(path);
      }
    };
    await walk(server.storeDir);
    expect(left).toEqual([]);
  });

  // ── File store only ───────────────────────────────────────────────────────

  const onFiles = postgres ? it.skip : it;

  onFiles("removes old temporary files and leaves new ones", async () => {
    await begin();
    const [old, fresh] = ["a.json.123.abc.tmp", "b.json.123.abc.tmp"].map((name) => join(server.storeDir, "runs", name));
    await Promise.all([writeFile(old!, ""), writeFile(fresh!, "")]);
    await utimes(old!, new Date(0), new Date(0));
    expect((await collectGarbage({ apply: true })).temporary_files).toEqual([join("runs", "a.json.123.abc.tmp")]);
    expect(await readdir(join(server.storeDir, "runs"))).toContain("b.json.123.abc.tmp");
  });

  onFiles("rebuilds a lost or damaged run list from the records", async () => {
    const ids = [await begin(), await begin()];
    const index = join(server.storeDir, "runs", "index.json");
    for (const breakIt of [() => rm(index), () => writeFile(index, "[{")]) {
      await breakIt();
      expect((await getRunStore().listRuns()).map((r) => r.run_id).sort()).toEqual([...ids].sort());
    }
  });

  onFiles("keeps an unreadable journal for inspection and goes on", async () => {
    const runId = await begin();
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(server.storeDir, ".journal"), { recursive: true });
    await writeFile(join(server.storeDir, ".journal", "0123456789abcdef.json"), "{");
    expect(await getCanonicalRun(runId)).not.toBeNull();
    expect(await readdir(join(server.storeDir, ".journal"))).toEqual(["0123456789abcdef.json.unreadable"]);
  });

  // ── Names that differ only in case ────────────────────────────────────────

  only("keeps runs apart whose ids differ only in case or in punctuation", async () => {
    const tag = unique("case");
    const ids = [`Run-${tag}`, `run-${tag}`, `RUN-${tag}`, `run.${tag}`, `run${tag}`];
    for (const id of ids) {
      await begin(id);
      await send(events, { events: [event(id, `only-in-${id}`, 1)] });
    }
    for (const id of ids) expect((await steps(id)).filter((s) => s.startsWith("only-in-"))).toEqual([`only-in-${id}`]);
    const names = ids.map((id) => fileKey(id).toLowerCase());
    expect(new Set(names).size).toBe(ids.length);
    await getRunStore().deleteRun(ids[0]!);
    expect(await getCanonicalRun(ids[0]!)).toBeNull();
    for (const id of ids.slice(1)) expect((await getCanonicalRun(id))?.identity.run_id).toBe(id);
  });

  onFiles("moves the file of an earlier release aside when a record needs its name", async () => {
    // Before Sprint 29, "Run-1" was stored as Run-1.json: on macOS and Windows that is also run-1.json.
    const upper = await begin("Run-1");
    const runs = join(server.storeDir, "runs");
    for (const suffix of [".json", ".canonical.json"]) {
      const text = await readFile(join(runs, `${fileKey(upper)}${suffix}`), "utf8");
      await rm(join(runs, `${fileKey(upper)}${suffix}`));
      await writeFile(join(runs, `run-1${suffix}`), text); // what such a disk would answer for either name
    }
    expect(await getCanonicalRun("run-1")).toBeNull();
    await begin("run-1");
    expect((await getCanonicalRun("run-1"))?.identity.run_id).toBe("run-1");
    expect((await getCanonicalRun("Run-1"))?.identity.run_id).toBe("Run-1");
    expect((await readdir(runs)).filter((n) => n.startsWith("Run-1~")).length).toBe(2);
  });

  onFiles("reads and moves files that an earlier release named, and answers when both names exist", async () => {
    const run = await recordRun(project);
    const id = `Old.${run.identity.run_id}`;
    const old = { ...run, identity: { ...run.identity, run_id: id } };
    await saveCanonicalRun(old);
    const runs = join(server.storeDir, "runs");
    const legacy = join(runs, `${id.replace(".", "")}.canonical.json`);
    const own = join(runs, `${fileKey(id)}.canonical.json`);
    await rename(own, legacy);
    expect((await getCanonicalRun(id))?.identity.run_id).toBe(id);
    await saveCanonicalRun(old);
    expect((await readdir(runs)).filter((n) => n.startsWith("Old") && n.endsWith(".canonical.json"))).toEqual([`${fileKey(id)}.canonical.json`]);
    // A backup copied over a newer store: the record under its own name is the newer one.
    await writeFile(legacy, (await readFile(own, "utf8")).replace("private summary", "older summary"));
    expect((await getCanonicalRun(id))?.execution.summary).toBe("private summary");
  });
});
