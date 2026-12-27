/** The file store and Postgres must give the same guarantees for the same evidence. */
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as start } from "@/app/api/runs/start/route";
import { POST as events } from "@/app/api/traces/events/route";
import { POST as boundaries } from "@/app/api/traces/boundaries/route";
import { GET as canonical } from "@/app/api/runs/[runId]/canonical/route";
import { getContentStore } from "@/lib/core/capture/contentStore";
import { getCanonicalRun, saveCanonicalRun } from "@/lib/core/capture/persistence";
import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";
import { compareRuns } from "@/lib/core/comparison/comparator";
import { getRunComparison, saveRunComparison } from "@/lib/core/comparison/persistence";
import { getEvalSuite, listEvaluationRuns, saveEvalSuite } from "@/lib/core/evals/persistence";
import { evaluateRun } from "@/lib/core/evals/runner";
import { createInvestigation } from "@/lib/core/investigation/service";
import { getInvestigation } from "@/lib/core/investigation/persistence";
import { BaselineManager } from "@/lib/core/regression/baseline";
import { getRegressionBaseline } from "@/lib/core/regression/persistence";
import { _resetDbClient, closeDb, sslModeFor } from "@/lib/db/client";
import { getRunStore } from "@/lib/db/getStores";
import { _resetMigrationFlag, ensureSchema } from "@/lib/db/migrate";
import { ProjectDeletionManager } from "@/lib/projects/projectDelete";
import { ProjectStore } from "@/lib/projects/projectStore";
import { fileKey } from "@/lib/storage/fileKey";
import { ACCESS_KEY, INGEST_KEY, PG_URL, post, stopPostgres, storeRun, suite, usePostgres, useTempStore } from "./helpers";

const uniq = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const startRun = (run_id: string, project_id: string) =>
  start(post("/api/runs/start", { run_id, project_id, project_name: project_id, workflow_id: "w", summary: "s" }, INGEST_KEY));

/** One project with a run, a comparison, an evaluation, a baseline and an investigation. */
async function seedProject(projectId: string) {
  await ProjectStore.createProject({ id: projectId, name: projectId });
  const [a, b] = [`${projectId}_a`, `${projectId}_b`];
  await startRun(a, projectId);
  await startRun(b, projectId);
  const baselineRun = await storeRun(a, projectId);
  const candidate = await storeRun(b, projectId);
  const evals = suite(`suite_${projectId}`);
  await saveEvalSuite(evals);
  const comparison = await compareRuns(baselineRun, candidate);
  await saveRunComparison(comparison);
  const evaluation = await evaluateRun(baselineRun, evals);
  const baseline = await BaselineManager.createBaseline({ projectId, runId: a, configurationHash: "c", evalSuiteId: evals.suite_id, evalSuiteVersion: 1, approvedBy: "t" });
  const investigation = await createInvestigation({ projectId, baselineRunId: a, title: "t", actor: "t" });
  return { a, b, evals, comparison, evaluation, baseline, investigation };
}

const suiteFor = (backend: "file" | "postgres") => () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  const id = (name: string) => `${name}_${backend}_${uniq}`;
  beforeEach(async () => {
    ({ dir, cleanup } = await useTempStore());
    process.env["FORCE_FILE_STORE"] = "1";
    if (backend === "postgres") await usePostgres();
  });
  afterEach(async () => { if (backend === "postgres") await stopPostgres(); delete process.env["FORCE_FILE_STORE"]; await cleanup(); });

  it("keeps every record of 40 concurrent writers to one run", async () => {
    const run = id("concurrent");
    await startRun(run, id("p"));
    const writes = Array.from({ length: 20 }, (_, i) => [
      events(post("/api/traces/events", { events: [{ event_id: `e${i}`, run_id: run, workflow_id: "w", timestamp: "2026-01-01T00:00:01.000Z", event_type: "node_completed", node_id: "n", status: "completed" }] }, INGEST_KEY)),
      boundaries(post("/api/traces/boundaries", { boundaries: [{ run_id: run, boundary_id: `b${i}`, boundary_type: "tool_call", name: "t", input: { i }, output: { i } }] }, INGEST_KEY)),
    ]).flat();
    expect((await Promise.all(writes)).map((r) => r.status)).toEqual(Array(40).fill(200));
    const saved = await getRunStore().getRun(run);
    expect(new Set(saved?.traceEvents.map((e) => e.event_id).filter((e) => /^e\d+$/.test(e))).size).toBe(20);
    const stored = (await getCanonicalRun(run))!.boundaries;
    expect(new Set(stored.map((b) => b.boundary_id)).size).toBe(20);
    expect(stored.map((b) => b.sequence_index).sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it("answers from a new process with the same evidence", async () => {
    const seeded = await seedProject(id("restart"));
    const probe = spawnSync(process.execPath, ["--import", "tsx", "-e", `
      import { getInvestigation } from "./lib/core/investigation/persistence.ts";
      import { getCanonicalRun } from "./lib/core/capture/persistence.ts";
      import { getRegressionBaseline } from "./lib/core/regression/persistence.ts";
      const found = [await getInvestigation(${JSON.stringify(seeded.investigation.id)}), await getCanonicalRun(${JSON.stringify(seeded.a)}), await getRegressionBaseline(${JSON.stringify(seeded.baseline.baseline_id)})];
      process.exit(found.every(Boolean) ? 0 : 2);
    `], { cwd: process.cwd(), env: { ...process.env }, encoding: "utf8" });
    expect(probe.status, probe.stderr).toBe(0);
  }, 30_000);

  it("deletes a project's evidence, and only that project's", async () => {
    const [gone, kept] = [await seedProject(id("gone")), await seedProject(id("kept"))];
    const preview = await ProjectDeletionManager.previewDeletion(id("gone"));
    expect(preview).toMatchObject({ runsCount: 2, evalRunsCount: 1, baselinesCount: 1 });
    await ProjectDeletionManager.confirmDelete(id("gone"), id("gone"));
    const remaining = async (p: typeof gone) => [
      await getCanonicalRun(p.a), await getRunStore().getRun(p.b), await getRunComparison(p.comparison.comparison_id),
      await getRegressionBaseline(p.baseline.baseline_id), await getInvestigation(p.investigation.id),
      (await listEvaluationRuns()).find((e) => e.evaluation_run_id === p.evaluation.evaluation_run_id) ?? null,
    ].map((record) => record !== null);
    expect(await remaining(gone)).toEqual(Array(6).fill(false));
    expect(await remaining(kept)).toEqual(Array(6).fill(true));
  });

  const large = (tag: string) => ({ tag, text: "x".repeat(8_000) });
  const capture = async (run: string, output: unknown) => {
    const body = { boundaries: [{ run_id: run, boundary_id: "big", boundary_type: "tool_call", name: "t", input: {}, output }] };
    expect((await boundaries(post("/api/traces/boundaries", body, INGEST_KEY))).status).toBe(200);
    return (await getCanonicalRun(run))!.boundaries[0]!.output!.content_ref!;
  };

  it("stores a large payload where the run is stored, and hands it to a reader elsewhere", async () => {
    const run = id("large");
    await startRun(run, id("p"));
    const ref = await capture(run, large(run));
    expect(ref).toMatch(/^blob:sha256:/);
    // The disk of a stateless server does not survive; the database does.
    if (backend === "postgres") await rm(dir, { recursive: true });
    const request = new Request(`http://127.0.0.1:3000/api/runs/${run}/canonical?content=inline`, { headers: { host: "127.0.0.1:3000", "x-reeprov-key": ACCESS_KEY } });
    const sent = runArtifactSchema.parse(await (await canonical(request, { params: Promise.resolve({ runId: run }) })).json());
    expect(sent.boundaries[0]!.output!.content).toEqual(large(run));
    // Saving it again takes the content back out; altered content is refused.
    await saveCanonicalRun(sent);
    expect((await getCanonicalRun(run))!.boundaries[0]!.output!.content).toBeUndefined();
    sent.boundaries[0]!.output!.content = large("forged");
    await expect(saveCanonicalRun(sent)).rejects.toMatchObject({ status: 422, error: "content_ref_mismatch" });
  });

  it("deletes a large payload with the last run that names it", async () => {
    const [a, b] = [id("share_a"), id("share_b")];
    await startRun(a, id("p"));
    await startRun(b, id("p"));
    const ref = await capture(a, large(uniq));
    expect(await capture(b, large(uniq))).toBe(ref);
    await getRunStore().deleteRun(a);
    expect(await getContentStore().has(ref)).toBe(true);
    await getRunStore().deleteRun(b);
    expect(await getContentStore().has(ref)).toBe(false);
  });

  it("keeps a payload that one run captures while another run with it is deleted", async () => {
    for (let round = 0; round < 8; round++) {
      const [old, next] = [id(`old${round}`), id(`new${round}`)];
      await startRun(old, id("p"));
      await startRun(next, id("p"));
      await capture(old, large(`race${round}`));
      const [, ref] = await Promise.all([getRunStore().deleteRun(old), capture(next, large(`race${round}`))]);
      expect(await getContentStore().has(ref)).toBe(true);
    }
  });

  it("never changes a suite version that evidence may already name", async () => {
    const original = suite(id("immutable"));
    await saveEvalSuite(original);
    await saveEvalSuite({ ...original, name: "renamed" });
    const weaker = { ...original, definitions: original.definitions.map((d) => ({ ...d, grader_config: { ...d.grader_config, expected: "low" } })) };
    await expect(saveEvalSuite(weaker as typeof original)).rejects.toMatchObject({ status: 409 });
    expect((await getEvalSuite(original.suite_id, 1))?.definitions[0]?.grader_config).toMatchObject({ expected: "high" });
  });

  it("restores from a backup", async () => {
    const seeded = await seedProject(id("backup"));
    const investigation = await getInvestigation(seeded.investigation.id);
    const artifact = await getCanonicalRun(seeded.a);
    const target = await mkdtemp(join(tmpdir(), "s26-restore-"));
    const admin = backend === "postgres" ? postgres(PG_URL!, { max: 1, onnotice: () => undefined }) : null;
    const restored = `restore_${uniq}`;
    try {
      if (admin) {
        const dump = spawnSync("pg_dump", ["--no-owner", PG_URL!], { encoding: "utf8", maxBuffer: 1 << 28 });
        expect(dump.status, dump.stderr).toBe(0);
        await admin.unsafe(`CREATE DATABASE ${restored}`);
        const url = new URL(PG_URL!);
        url.pathname = `/${restored}`;
        const load = spawnSync("psql", ["-q", "-v", "ON_ERROR_STOP=1", url.href], { input: dump.stdout, encoding: "utf8", maxBuffer: 1 << 28 });
        expect(load.status, load.stderr).toBe(0);
        await closeDb();
        _resetDbClient();
        _resetMigrationFlag();
        process.env["DATABASE_URL"] = url.href;
      } else {
        await cp(dir, target, { recursive: true });
      }
      for (const key of ["REEPROV_STORE_DIR", "REEPROV_HOME"]) process.env[key] = target;
      expect(await getInvestigation(seeded.investigation.id)).toEqual(investigation);
      expect(await getCanonicalRun(seeded.a)).toEqual(artifact);
    } finally {
      if (admin) {
        await closeDb();
        await admin.unsafe(`DROP DATABASE IF EXISTS ${restored}`);
        await admin.end();
      }
      await rm(target, { recursive: true, force: true });
    }
  }, 60_000);
};

describe("data integrity on the file store", suiteFor("file"));
describe.skipIf(!PG_URL)("data integrity on PostgreSQL", suiteFor("postgres"));

describe("file store recovery", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  beforeEach(async () => { ({ dir, cleanup } = await useTempStore()); });
  afterEach(() => cleanup());

  it("lists runs after an interrupted index write, and never loses the older ones", async () => {
    await startRun("r1", "p");
    const index = (await readdir(dir, { recursive: true })).find((f) => /runs[\\/]index\.json$/.test(f))!;
    await writeFile(join(dir, index), '[{"run_id":"r');
    expect((await getRunStore().listRuns()).map((r) => r.run_id)).toEqual(["r1"]);
    await startRun("r2", "p");
    expect((await getRunStore().listRuns()).map((r) => r.run_id).sort()).toEqual(["r1", "r2"]);
  });

  it("gives ids that differ only in punctuation their own file", () => {
    expect(fileKey("run-1_a@2")).toBe("run-1_a@2");
    expect(new Set(["a.b", "ab", "a/b", "../ab"].map(fileKey)).size).toBe(4);
    expect(fileKey("../../etc/passwd")).not.toMatch(/[./]/);
  });
});

describe("Postgres connection", () => {
  it("honours sslmode and defaults to TLS for remote hosts", () => {
    expect(sslModeFor("postgres://u@localhost/db")).toBe(false);
    expect(sslModeFor("postgres://u@db.example.com/db")).toBe("require");
    expect(sslModeFor("postgres://u@localhost.example.com/db")).toBe("require");
    expect(sslModeFor("postgres://u@postgres/db?sslmode=disable")).toBe(false);
  });

  it("reports an outage as an error, not as missing or saved evidence", async () => {
    const { cleanup } = await useTempStore();
    process.env["DATABASE_URL"] = "postgres://postgres@127.0.0.1:1/none";
    _resetDbClient();
    _resetMigrationFlag();
    try {
      await expect(getCanonicalRun("r")).rejects.toThrow();
      await expect(getInvestigation("i")).rejects.toThrow();
      await expect(saveEvalSuite(suite())).rejects.toThrow();
    } finally {
      await stopPostgres();
      await cleanup();
    }
  });
});

describe.skipIf(!PG_URL)("PostgreSQL migration", () => {
  it("upgrades a schema from before Sprint 26 and keeps its rows; running it again changes nothing", async () => {
    const admin = postgres(PG_URL!, { max: 1, onnotice: () => undefined });
    const name = `upgrade_${uniq}`;
    const url = new URL(PG_URL!);
    url.pathname = `/${name}`;
    const { cleanup } = await useTempStore();
    await admin.unsafe(`CREATE DATABASE ${name}`);
    const db = postgres(url.href, { max: 1, onnotice: () => undefined });
    const migrate = async () => { _resetMigrationFlag(); await ensureSchema(); };
    try {
      process.env["DATABASE_URL"] = url.href;
      _resetDbClient();
      await migrate();
      await startRun("old", "p");
      await db.unsafe(`
        DROP TABLE ap_schema_migrations;
        ALTER TABLE ap_trace_events DROP COLUMN agent_id, DROP COLUMN parent_event_id, DROP COLUMN ingest_seq;
        ALTER TABLE ap_tool_calls DROP COLUMN metadata, DROP COLUMN ingest_seq;
        ALTER TABLE ap_eval_results DROP COLUMN metadata, DROP COLUMN ingest_seq;
        ALTER TABLE ap_eval_results ALTER COLUMN score TYPE NUMERIC(6,4);
      `);
      await migrate();
      await migrate();
      expect((await getRunStore().getRun("old"))?.traceEvents.length).toBeGreaterThan(0);
      const [score] = await db`SELECT data_type FROM information_schema.columns WHERE table_name = 'ap_eval_results' AND column_name = 'score'`;
      expect(score?.["data_type"]).toBe("double precision");
    } finally {
      await stopPostgres();
      await db.end();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name}`);
      await admin.end();
      await cleanup();
    }
  }, 30_000);
});
