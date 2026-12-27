/** Upgrades of a store that Sprint 28 wrote (tests/fixtures/s28-store): what stays readable, and the way back. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { inlinePayloads } from "@/lib/core/capture/payloads";
import { listEvaluationRuns } from "@/lib/core/evals/persistence";
import { runHostReplay } from "@/lib/core/external/hostRunner";
import { listRegressionGateResults } from "@/lib/core/regression/persistence";
import { listReplaysForRun } from "@/lib/core/replay/persistence";
import { runReliability } from "@/lib/core/trust/runReliability";
import { _resetDbClient, closeDb, getDb } from "@/lib/db/client";
import { getIntegrationStore, getRunStore } from "@/lib/db/getStores";
import { _resetMigrationFlag, ensureSchema, SCHEMA_VERSION } from "@/lib/db/migrate";
import { ProjectDeletionManager } from "@/lib/projects/projectDelete";
import { collectGarbage, verifyStore } from "@/lib/storage/maintenance";
import { PG_URL, useTempStore } from "../s26/helpers";
import { BASELINE, corpusHost } from "../s28/corpusHost";

const FIXTURE = join(process.cwd(), "tests/fixtures/s28-store");
/** The agent that made the recordings. */
const host = corpusHost({ ...BASELINE, output: { ...BASELINE.output, severity: "high" } });
const RUNS = ["Run_S28_MixedCase", "run_s28_complete", "run_s28_died", "run_s28_other"];

function unpack(archive: string, into: string) {
  const run = spawnSync("tar", ["xzf", join(FIXTURE, archive), "-C", into], { encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
}

/** Every record of the old store, read by this version. */
async function expectAllReadable() {
  const listed = (await getRunStore().listRuns()).map((r) => r.run_id).sort();
  expect(listed.filter((id) => !id.startsWith("fork_"))).toEqual(RUNS);
  expect(listed).toHaveLength(5);
  for (const id of RUNS) {
    const run = await inlinePayloads((await getCanonicalRun(id))!);
    expect(run.identity.run_id).toBe(id);
    expect(JSON.stringify(run)).toContain("x".repeat(6000)); // the payload that is stored apart
    const replay = await runHostReplay({ source: run, adapter: host });
    expect(replay.status, id).toBe(id === "run_s28_died" ? "UNSUPPORTED" : "MATCHED");
  }
  const view = (await runReliability("run_s28_complete")) as unknown as Record<string, Array<{ trust: { attribution: { status: string; note: string } } }>>;
  expect(view["replays"]).toHaveLength(1);
  expect(view["forks"]).toHaveLength(1);
  for (const result of [...view["replays"]!, ...view["forks"]!]) expect(result.trust.attribution).toMatchObject({ status: "UNSIGNED", note: expect.stringContaining("before") });
  expect(await runReliability("run_s28_died")).toMatchObject({ status: "running", evidence: { state: "UNFINISHED" } });
  expect(await listEvaluationRuns()).toHaveLength(2);
  expect(await listRegressionGateResults()).toHaveLength(1);
  expect((await getIntegrationStore().listIntegrations()).map((i) => i.projectId).sort()).toEqual(["s28-other", "s28-project"]);
  expect((await verifyStore()).problems).toEqual([]);
}

describe("a Sprint 28 file store", () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  beforeEach(async () => {
    ({ dir, cleanup } = await useTempStore());
    process.env["FORCE_FILE_STORE"] = "1";
    unpack("files.tar.gz", dir);
  });
  afterEach(async () => { delete process.env["FORCE_FILE_STORE"]; await cleanup(); });

  it("is readable without a migration step, and reading changes no record", async () => {
    const before = spawnSync("tar", ["cf", "-", "--sort=name", "runs", "replays", "evals", "regressions", "blobs"], { cwd: dir, maxBuffer: 1 << 28 }).stdout;
    await expectAllReadable();
    const after = spawnSync("tar", ["cf", "-", "--sort=name", "runs", "replays", "evals", "regressions", "blobs"], { cwd: dir, maxBuffer: 1 << 28 }).stdout;
    expect(after.equals(before)).toBe(true);
  });

  it("stays readable while records are rewritten one by one, and comes back from its backup", async () => {
    const backup = await mkdtemp(join(tmpdir(), "s29-backup-"));
    try {
      await cp(dir, backup, { recursive: true });
      const { mutateCanonicalRun } = await import("@/lib/core/capture/persistence");
      await mutateCanonicalRun("Run_S28_MixedCase", (run) => ({ artifact: { ...run!, execution: { ...run!.execution, summary: "rewritten" } }, value: undefined }));
      await expectAllReadable();
      await rm(dir, { recursive: true });
      await cp(backup, dir, { recursive: true });
      await expectAllReadable();
    } finally {
      await rm(backup, { recursive: true, force: true });
    }
  });

  it("deletes one old project completely and leaves the other", async () => {
    await ProjectDeletionManager.confirmDelete("s28-project", "s28-project");
    expect((await getRunStore().listRuns()).map((r) => r.run_id)).toEqual(["run_s28_other"]);
    expect(await listReplaysForRun("run_s28_complete")).toEqual([]);
    expect((await readdir(join(dir, "runs"))).filter((n) => n.endsWith(".json")).sort()).toEqual(["index.json", "run_s28_other.canonical.json", "run_s28_other.json"]);
    expect((await collectGarbage({ minAgeMs: 0 })).unreferenced_payloads).toEqual([]);
  });
});

describe.skipIf(!PG_URL)("a Sprint 28 database", () => {
  const name = `s29_upgrade_${process.pid}_${Date.now().toString(36)}`;
  let admin: ReturnType<typeof postgres>;
  let dir: string;
  let cleanup: () => Promise<void>;
  const urlOf = (database: string) => { const url = new URL(PG_URL!); url.pathname = `/${database}`; return url.href; };
  const psql = (database: string, input: string) => {
    const run = spawnSync("psql", ["-q", "-v", "ON_ERROR_STOP=1", urlOf(database)], { input, encoding: "utf8", maxBuffer: 1 << 28 });
    expect(run.status, run.stderr).toBe(0);
  };
  const use = async (database: string) => {
    await closeDb();
    _resetDbClient();
    _resetMigrationFlag();
    process.env["DATABASE_URL"] = urlOf(database);
  };
  const sprint28 = () => gunzipSync(readFileSync(join(FIXTURE, "postgres.sql.gz"))).toString();

  beforeEach(async () => {
    ({ dir, cleanup } = await useTempStore());
    admin = postgres(PG_URL!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE DATABASE ${name}`);
    psql(name, sprint28());
    await use(name);
  });
  afterEach(async () => {
    await closeDb();
    _resetDbClient();
    _resetMigrationFlag();
    delete process.env["DATABASE_URL"];
    for (const database of [name, `${name}_b`]) await admin.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
    await cleanup();
  });

  it("is migrated on first use, with every record readable from the database alone", async () => {
    await ensureSchema();
    expect((await getDb()`SELECT version FROM ap_schema_migrations ORDER BY version`).map((r) => r["version"])).toEqual(Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
    await expectAllReadable();
  });

  it("is migrated once when several servers start together", async () => {
    const start = () => new Promise<number | null>((resolve) => {
      void import("node:child_process").then(({ spawn }) => {
        spawn(process.execPath, ["--import", "tsx", "-e", `import { ensureSchema } from "./lib/db/migrate.ts"; import { closeDb } from "./lib/db/client.ts"; await ensureSchema(); await closeDb();`], { env: process.env, stdio: "ignore" }).once("exit", resolve);
      });
    });
    expect(await Promise.all([start(), start(), start()])).toEqual([0, 0, 0]);
    expect(await getDb()`SELECT version FROM ap_schema_migrations ORDER BY version`).toHaveLength(SCHEMA_VERSION);
    await expectAllReadable();
  }, 60_000);

  it("finishes a migration that was killed between two versions", async () => {
    const killed = spawnSync(process.execPath, ["--import", "tsx", "-e", `import { ensureSchema } from "./lib/db/migrate.ts"; await ensureSchema();`], {
      env: { ...process.env, REEPROV_FAULT_POINT: "migration.between" }, encoding: "utf8",
    });
    expect(killed.signal, killed.stderr).toBe("SIGKILL");
    expect((await getDb()`SELECT version FROM ap_schema_migrations`).map((r) => r["version"])).toEqual([1]);
    await ensureSchema();
    await expectAllReadable();
  }, 60_000);

  it("refuses a database that a newer release has migrated", async () => {
    await ensureSchema();
    await getDb()`INSERT INTO ap_schema_migrations (version, name) VALUES (${SCHEMA_VERSION + 1}, 'future')`;
    await use(name);
    await expect(getCanonicalRun("run_s28_complete")).rejects.toMatchObject({ status: 503, error: "schema_too_new" });
  });

  it("comes back from the backup made before and after the upgrade", async () => {
    const dump = () => {
      const run = spawnSync("pg_dump", ["--no-owner", urlOf(name)], { encoding: "utf8", maxBuffer: 1 << 28 });
      expect(run.status, run.stderr).toBe(0);
      return run.stdout;
    };
    const before = dump();
    await ensureSchema();
    const after = dump();
    for (const [backup, versions] of [[before, 0], [after, SCHEMA_VERSION]] as const) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name}_b WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${name}_b`);
      psql(`${name}_b`, backup);
      await use(`${name}_b`);
      const [table] = await getDb()`SELECT to_regclass('ap_schema_migrations')::text AS name`;
      expect(table!["name"] === null ? 0 : (await getDb()`SELECT 1 FROM ap_schema_migrations`).length).toBe(versions);
      await expectAllReadable();
    }
  }, 60_000);

  it("only adds: the tables and columns that Sprint 28 reads and writes are unchanged", async () => {
    const columns = async () => (await getDb()`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`).map((r) => String(r["c"]));
    const before = await columns();
    await ensureSchema();
    const after = new Set(await columns());
    expect(before.filter((c) => !after.has(c))).toEqual([]);
  });

  it("does not bring back a deleted run from the local copy that Sprint 28 kept next to the database", async () => {
    await mkdir(dir, { recursive: true });
    unpack("postgres-local-copies.tar.gz", dir);
    await ProjectDeletionManager.confirmDelete("s28-project", "s28-project");
    unpack("postgres-local-copies.tar.gz", dir); // as if another server still had them
    expect(await getCanonicalRun("run_s28_complete")).toBeNull();
    expect(await listReplaysForRun("run_s28_complete")).toEqual([]);
    expect((await getRunStore().listRuns()).map((r) => r.run_id)).toEqual(["run_s28_other"]);
    const found = await collectGarbage({ apply: true, minAgeMs: 0 });
    expect(found.leftover_copies.length).toBeGreaterThan(0);
    expect((await collectGarbage({ minAgeMs: 0 })).leftover_copies).toEqual([]);
    expect((await getCanonicalRun("run_s28_other"))?.identity.run_id).toBe("run_s28_other");
  });
});
