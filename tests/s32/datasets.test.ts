/** Dataset versions are permanent once released. On files and PostgreSQL. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as casesPost } from "@/app/api/evals/cases/route";
import { POST as curate } from "@/app/api/regressions/curate/route";
import { hashPayload } from "@/lib/core/capture/hashing";
import type { EvalDataset } from "@/lib/core/contracts/evalDefinitions";
import { getEvalDataset, listDatasetVersions, listEvalSuites } from "@/lib/core/evals/persistence";
import { closeDb, _resetDbClient, getDb } from "@/lib/db/client";
import { ProjectDeletionManager } from "@/lib/projects/projectDelete";
import { ProjectStore } from "@/lib/projects/projectStore";
import { storeRoot } from "@/lib/storage/storeTransaction";
import { fileKey } from "@/lib/storage/fileKey";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { InProcessReeprov } from "../s13/inProcessReeprov";
import { backends, startBackend, stopBackend, unavailable } from "../s29/helpers";
import { call, caseOf, datasetProject, gate, getDataset, putBaseline, putDataset, putSuite, storeRun, suite, unique } from "./helpers";

describe.each(backends)("datasets on %s", (_name, postgres) => {
  const only = unavailable(postgres) ? it.skip : it;
  let server: InProcessReeprov;
  let id: string;
  beforeEach(async () => {
    if (unavailable(postgres)) return;
    server = await startBackend(postgres);
    id = unique("ds");
  });
  afterEach(async () => { if (!unavailable(postgres)) await stopBackend(server, postgres); });

  only("stores a version, reads it, and answers the same submission with the same version", async () => {
    const first = await putDataset({ dataset_id: id, cases: [caseOf("b"), caseOf("a")] });
    expect(first).toMatchObject({ status: 201, body: { dataset: { version: 1, state: "RELEASED" } } });
    expect((await getDataset(id, 1)).body.dataset).toEqual(first.body.dataset);
    for (const version of [undefined, 1]) {
      const again = await putDataset({ dataset_id: id, version, cases: [caseOf("a"), caseOf("b")] });
      expect(again.body.dataset).toEqual(first.body.dataset);
    }
    expect(await listDatasetVersions(id)).toHaveLength(1);
  });

  only("computes the fingerprint itself, whatever the caller claims", async () => {
    const { body } = await putDataset({ dataset_id: id, content_hash: "claimed", cases: [caseOf("a")] });
    expect(body.dataset.content_hash).toBe(hashPayload((await getEvalDataset(id, 1))!.cases));
    const suiteId = unique("suite");
    await putSuite({ ...suite(suiteId), content_hash: "claimed" });
    expect((await listEvalSuites()).find((s) => s.suite_id === suiteId)!.content_hash).toMatch(/^[0-9a-f:sh]{64,}/);
  });

  only("refuses other content under a released version, and takes it as a new one", async () => {
    await putDataset({ dataset_id: id, version: 1, cases: [caseOf("a")] });
    for (const cases of [[caseOf("a", "low")], [caseOf("a"), caseOf("b")], [caseOf("renamed")]]) {
      expect(await putDataset({ dataset_id: id, version: 1, cases })).toMatchObject({ status: 409, body: { error: "dataset_version_conflict" } });
    }
    expect((await putDataset({ dataset_id: id, version: 1, state: "DRAFT", cases: [caseOf("a")] })).status).toBe(409);
    expect((await getDataset(id, 1)).body.dataset.cases).toHaveLength(1);
    expect((await putDataset({ dataset_id: id, cases: [caseOf("a"), caseOf("b")] })).body.dataset.version).toBe(2);
    expect((await getDataset(id, 1)).body.dataset.cases).toHaveLength(1);
    expect((await getDataset(id)).body.dataset.version).toBe(2);
  });

  only("refuses unusable datasets", async () => {
    expect(await putDataset({ dataset_id: id, cases: [caseOf("a"), caseOf("a")] })).toMatchObject({ status: 400, body: { error: "duplicate_case_id" } });
    expect(await putDataset({ dataset_id: id, cases: [] })).toMatchObject({ status: 400, body: { error: "empty_dataset" } });
    await putDataset({ dataset_id: id, version: 3, cases: [caseOf("a")] });
    expect(await putDataset({ dataset_id: id, version: 2, cases: [caseOf("b")] })).toMatchObject({ status: 409, body: { error: "dataset_version_order" } });
    expect((await putDataset({ dataset_id: id, version: 0, cases: [caseOf("a")] })).status).toBe(400);
  });

  only("lets a draft change until it is released", async () => {
    await putDataset({ dataset_id: id, state: "DRAFT", cases: [caseOf("a")] });
    await putDataset({ dataset_id: id, version: 1, state: "DRAFT", cases: [caseOf("a"), caseOf("b")] });
    const released = await putDataset({ action: "release", dataset_id: id, version: 1 });
    expect(released.body.dataset).toMatchObject({ version: 1, state: "RELEASED", cases: [{ case_id: "a" }, { case_id: "b" }] });
    expect(released.body.dataset.released_at).toBeTruthy();
    expect((await putDataset({ action: "release", dataset_id: id, version: 1 })).body.dataset).toEqual(released.body.dataset);
    expect((await putDataset({ dataset_id: id, version: 1, state: "DRAFT", cases: [caseOf("c")] })).status).toBe(409);
    expect((await putDataset({ action: "release", dataset_id: id, version: 9 })).status).toBe(404);
  });

  only("gives simultaneous writers different versions, and keeps one of two that claim the same", async () => {
    const taken = await Promise.all(Array.from({ length: 6 }, (_, i) => putDataset({ dataset_id: id, cases: [caseOf(`c${i}`)] })));
    expect(taken.map((t) => t.body.dataset.version).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const claims = await Promise.all(["x", "y", "z"].map((c) => putDataset({ dataset_id: id, version: 7, cases: [caseOf(c)] })));
    expect(claims.map((c) => c.status).sort()).toEqual([201, 409, 409]);
    const winner = claims.find((c) => c.status === 201)!.body.dataset;
    expect((await getDataset(id, 7)).body.dataset).toEqual(winner);
  });

  only("collects cases in a draft next to the released version, with their provenance", async () => {
    const run = unique("run");
    await storeRun(run, "p1");
    await putDataset({ dataset_id: id, cases: [caseOf("a")] });
    const curated = await call<{ evalCase: { dataset_version: number } }>(curate, "/api/regressions/curate", { run_id: run, dataset_id: id, case_name: "incident", curated_by: "ana", source_incident: "INC-1" });
    expect(curated).toMatchObject({ status: 201, body: { evalCase: { dataset_version: 2 } } });
    const added = await call(casesPost, "/api/evals/cases", { run_id: run, dataset_id: id, case_name: "another" });
    expect(added.body).toMatchObject({ case: { dataset_version: 2 } });
    expect((await getDataset(id, 1)).body.dataset.cases).toHaveLength(1);
    const draft = (await getDataset(id, 2)).body.dataset;
    expect(draft).toMatchObject({ state: "DRAFT", based_on_version: 1 });
    expect(draft.cases).toHaveLength(3);
    expect(draft.cases[1]!.metadata).toMatchObject({ source_incident: "INC-1", curated_by: "ana", source_run_id: run });
    expect((await call(casesPost, "/api/evals/cases", { run_id: run, dataset_id: id, dataset_version: 1, case_name: "late" })).status).toBe(409);
  });

  only("keeps a project's dataset to that project, and removes it with the project", async () => {
    const [mine, theirs] = [unique("p"), unique("p")];
    await ProjectStore.createProject({ id: mine, name: mine });
    await putDataset({ dataset_id: id, project_id: mine, cases: [caseOf("a")] });
    expect(await putDataset({ dataset_id: id, project_id: theirs, cases: [caseOf("b")] })).toMatchObject({ status: 409, body: { error: "dataset_owner_conflict" } });
    const [suiteId, run] = [unique("suite"), unique("run")];
    await putSuite(suite(suiteId));
    await storeRun(run, theirs);
    const foreign = await putBaseline({ project_id: theirs, eval_suite_id: suiteId, dataset_id: id, dataset_version: 1, case_runs: [{ case_id: "a", run_id: run }] });
    expect(foreign).toMatchObject({ status: 404, body: { error: "dataset_not_found" } });
    expect((await call(casesPost, "/api/evals/cases", { run_id: run, dataset_id: id, case_name: "x" })).status).toBe(409);
    await ProjectDeletionManager.confirmDelete(mine, mine);
    expect(await getEvalDataset(id, 1)).toBeNull();
  });

  only("finds the same versions after a restart", async () => {
    await putDataset({ dataset_id: id, cases: [caseOf("a")] });
    await putDataset({ dataset_id: id, cases: [caseOf("b")] });
    const before = await listDatasetVersions(id);
    if (postgres) {
      await closeDb();
      _resetDbClient();
    }
    expect(await listDatasetVersions(id)).toEqual(before);
  });

  /** Writes a record as releases before Sprint 32 stored it. */
  async function storeHistorical(dataset: Omit<EvalDataset, "state">) {
    if (postgres) {
      const sql = getDb();
      await sql`INSERT INTO ap_eval_datasets (dataset_id, version, name, content_hash, case_count, dataset_data)
        VALUES (${dataset.dataset_id}, ${dataset.version}, ${dataset.name}, ${dataset.content_hash}, ${dataset.cases.length}, ${sql.json(dataset as never)})`;
    } else {
      const dir = join(storeRoot(), "evals", "datasets");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${fileKey(`${dataset.dataset_id}@${dataset.version}`)}.json`), JSON.stringify(dataset));
    }
  }

  only("reads a historical dataset as it is, and lets it gate only after an explicit release", async () => {
    const old = { dataset_id: id, name: "old", version: 1, cases: [{ ...caseOf("a"), artifact_refs: [], tags: [], metadata: {} }], created_at: "2026-01-01T00:00:00.000Z", content_hash: "initial" };
    await storeHistorical(old as never);
    const read = (await getDataset(id, 1)).body.dataset;
    expect(read).toMatchObject({ version: 1, content_hash: "initial", cases: [{ case_id: "a" }] });
    expect(read.state).toBeUndefined();
    expect(await listDatasetVersions(id)).toHaveLength(1);

    const [suiteId, run] = [unique("suite"), unique("run")];
    await putSuite(suite(suiteId));
    await storeRun(run, "p1");
    const approve = () => putBaseline({ project_id: "p1", eval_suite_id: suiteId, dataset_id: id, dataset_version: 1, case_runs: [{ case_id: "a", run_id: run }] });
    expect(await approve()).toMatchObject({ status: 409, body: { error: "dataset_not_released" } });
    expect((await putDataset({ dataset_id: id, version: 1, cases: [caseOf("other")] })).status).toBe(409);

    const released = (await putDataset({ action: "release", dataset_id: id, version: 1 })).body.dataset;
    expect(released).toMatchObject({ version: 1, state: "RELEASED", created_at: old.created_at });
    expect(released.cases).toEqual(read.cases);
    expect((await approve()).status).toBe(201);
  });

  only("never compares results of different versions", async () => {
    const project = unique("p");
    const { baselineId, datasetId, candidate } = await datasetProject(project);
    await putDataset({ dataset_id: datasetId, project_id: project, cases: [caseOf("a"), caseOf("b", "low"), caseOf("c")] });
    const case_runs = await candidate({ a: "high", b: "low" });
    expect((await gate({ baseline_id: baselineId, case_runs })).body).toMatchObject({ status: "PASS", exit_code: 0 });
    const other = await gate({ baseline_id: baselineId, case_runs, dataset_id: datasetId, dataset_version: 2 });
    expect(other.body).toMatchObject({ status: "NOT_COMPARABLE", exit_code: 2, reason_codes: ["DATASET_MISMATCH"] });
  });
});
