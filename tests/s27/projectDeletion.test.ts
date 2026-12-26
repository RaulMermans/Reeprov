/** D17: deleting a project needs its id, repeated by an operator. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { DELETE } from "@/app/api/projects/[projectId]/route";
import { getRunStore } from "@/lib/db/getStores";
import { ProjectStore } from "@/lib/projects/projectStore";
import { ACCESS_KEY, PG_URL, storeRun, stopPostgres, usePostgres, useTempStore } from "../s26/helpers";

const suiteFor = (backend: "files" | "postgres") => () => {
  const uniq = Date.now().toString(36);
  const [target, other] = [`del-target-${uniq}`, `del-other-${uniq}`];
  let cleanup: () => Promise<void>;
  let ingestKey: string;

  beforeEach(async () => {
    ({ cleanup } = await useTempStore());
    process.env["REEPROV_MODE"] = "self_hosted";
    if (backend === "postgres") await usePostgres();
    ingestKey = (await ProjectStore.createProject({ id: target, name: "Target" })).rawIngestKey;
    await ProjectStore.createProject({ id: other, name: "Other" });
    for (const project of [target, other]) await storeRun(`run-${project}`, project);
  });
  afterEach(async () => {
    for (const project of [target, other]) await remove(project, project);
    delete process.env["REEPROV_MODE"];
    if (backend === "postgres") await stopPostgres();
    await cleanup();
  });

  const remove = async (projectId: string, confirmation?: string, key = ACCESS_KEY) => {
    const query = confirmation === undefined ? "" : `?confirmation=${encodeURIComponent(confirmation)}`;
    const res = await DELETE(
      new NextRequest(`http://studio.test/api/projects/${projectId}${query}`, { method: "DELETE", headers: { "x-reeprov-key": key } }),
      { params: Promise.resolve({ projectId }) },
    );
    return { status: res.status, body: await res.json() as { error?: string } };
  };

  it("refuses a missing, empty, wrong or foreign confirmation and deletes nothing", async () => {
    expect(await remove(target)).toMatchObject({ status: 400, body: { error: "confirmation_required" } });
    expect(await remove(target, "")).toMatchObject({ status: 400, body: { error: "confirmation_required" } });
    for (const wrong of ["true", "Target", target.toUpperCase(), ` ${target}`, other]) {
      expect(await remove(target, wrong), wrong).toMatchObject({ status: 400, body: { error: "confirmation_mismatch" } });
    }
    expect(await ProjectStore.getProject(target)).not.toBeNull();
  });

  it("refuses the project's own ingest key even with the confirmation", async () => {
    expect([401, 403]).toContain((await remove(target, target, ingestKey)).status);
    expect(await ProjectStore.getProject(target)).not.toBeNull();
  });

  it("deletes the confirmed project and leaves the other as it was", async () => {
    const before = await ProjectStore.getProject(other);
    expect((await remove(target, target)).status).toBe(200);
    expect(await ProjectStore.getProject(target)).toBeNull();
    expect(await ProjectStore.getProject(other)).toEqual(before);
    expect(await getRunStore().getRun(`run-${target}`)).toBeNull();
    expect(await remove(target, target)).toMatchObject({ status: 404, body: { error: "project_not_found" } });
  });
};

describe("project deletion on files", suiteFor("files"));
describe.skipIf(!PG_URL)("project deletion on PostgreSQL", suiteFor("postgres"));
