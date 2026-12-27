/** A project leaves one store and arrives in another with everything its decisions were made from, or not at all. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as exportGet } from "@/app/api/projects/[projectId]/export/route";
import { POST as importPost } from "@/app/api/project-imports/route";
import { listCredentials } from "@/lib/auth/projectCredentials";
import { generateRunnerKey, readPrivateKey, signEnvelope } from "@/lib/core/attestation/envelope";
import { registerRunnerKey } from "@/lib/core/attestation/registry";
import { inlinePayloads } from "@/lib/core/capture/payloads";
import { getCanonicalRun } from "@/lib/core/capture/persistence";
import { runReliability } from "@/lib/core/trust/runReliability";
import { getIntegrationStore, getRunStore } from "@/lib/db/getStores";
import { ProjectDeletionManager } from "@/lib/projects/projectDelete";
import { ProjectStore } from "@/lib/projects/projectStore";
import { archiveDigest, countKinds, entryOf, type ProjectArchive } from "@/lib/projects/portability/format";
import { NOT_ARCHIVED, RECORD_KINDS, collectionOf } from "@/lib/projects/portability/kinds";
import { verifyStore } from "@/lib/storage/maintenance";
import { collections } from "@/lib/storage/recordCollection";
import { host, replayOf } from "../s29/helpers";
import { runHostReplay } from "@/lib/core/external/hostRunner";
import { answer, gate, OWNER, readGate, request, storeRun, unique } from "../s32/helpers";
import { BACKENDS, fullProject, LARGE, Stores, type Backend, type FullProject } from "./helpers";

const exportOf = async (projectId: string, query = "") => {
  const { status, body } = await answer(await exportGet(request(`/api/projects/${projectId}/export${query}`, OWNER), { params: Promise.resolve({ projectId }) }));
  return { status, body: body as unknown as ProjectArchive & { error?: string; message?: string } };
};
const bring = async (archive: unknown, query = "") => {
  const { status, body } = await answer(await importPost(request(`/api/project-imports${query}`, OWNER, archive)));
  return { status, body: body as unknown as { status?: string; error?: string; message?: string; conflicts?: string[]; counts?: Record<string, number> } };
};
/** Changes an archive the way somebody would who recomputes every checksum. */
function reseal(archive: ProjectArchive, change: (a: ProjectArchive) => void): ProjectArchive {
  const copy = structuredClone(archive);
  change(copy);
  copy.entries = copy.entries.map((e) => entryOf(e.kind, e.id, e.data));
  copy.counts = countKinds(copy.entries);
  const { digest: _digest, ...rest } = copy;
  return { ...rest, digest: archiveDigest(rest) };
}
const content = (a: ProjectArchive) => Object.fromEntries(a.entries.map((e) => [`${e.kind} ${e.id}`, e.sha256]));

/** What a reader sees of the evidence and of every decision over it. */
async function view(p: FullProject) {
  const decisions = [];
  for (const id of [p.passGate, p.failGate]) decisions.push((await readGate(id)).body);
  return {
    decisions,
    reliability: [await runReliability(p.runId), await runReliability(p.candidates[0]!.run_id)],
  };
}

const stores = new Stores();
beforeAll(() => stores.open());
afterAll(() => stores.close());

for (const from of BACKENDS) {
  describe(`a project exported from ${from}`, () => {
    let useSource: () => Promise<void>;
    let p: FullProject;
    let archive: ProjectArchive;
    let before: Awaited<ReturnType<typeof view>>;
    beforeAll(async () => {
      useSource = await stores.create(from);
      await useSource();
      p = await fullProject();
      await storeRun(unique("foreign"), "somebody-else");
      before = await view(p);
      const exported = await exportOf(p.project.id);
      expect(exported.body.message).toBeUndefined();
      archive = exported.body;
    }, 60_000);

    it("holds every kind of record, and no credential", () => {
      const kinds = Object.keys(archive.counts);
      for (const kind of ["run", "payload", ...RECORD_KINDS.filter((k) => k !== "gate_policy")]) expect(kinds, kind).toContain(kind);
      expect(archive).toMatchObject({ missing_references: [], omitted: [], source: { backend: from === "files" ? "files" : "postgres" } });
      const text = JSON.stringify(archive);
      expect(text).toContain(LARGE.slice(0, 100));
      expect(text).not.toContain("somebody-else");
      for (const secret of [...p.secrets, "PRIVATE KEY", "key_hash", "ingestKeyHash", "ingestKeyPreview"]) expect(text.includes(secret)).toBe(false);
    });

    for (const to of ["files", "PostgreSQL"] as Backend[]) {
      it.skipIf(!BACKENDS.includes(to))(`arrives complete in ${to}`, async () => {
        const useTarget = await stores.create(to);
        await useTarget();
        expect(await bring(archive, "?dry_run=true")).toMatchObject({ status: 200, body: { status: "VALID" } });
        expect(await getRunStore().listRuns()).toEqual([]);
        const imported = await bring(archive);
        expect(imported).toMatchObject({ status: 201, body: { status: "IMPORTED", counts: archive.counts } });
        // A lost answer: the same archive again changes nothing.
        expect(await bring(archive)).toMatchObject({ status: 200, body: { status: "ALREADY_IMPORTED" } });

        // The same evidence gives the same answers, signed results and revoked keys included.
        const after = await view(p);
        expect(after.decisions).toEqual(before.decisions);
        expect(after.decisions.map((d) => [d.gateResult.status, d.current, d.authorizes_release])).toEqual([["PASS", true, true], ["FAIL", true, false]]);
        expect(after.reliability).toEqual(before.reliability);
        expect(JSON.stringify(after.reliability)).toContain('"status":"SIGNED"');
        // The gate finds its earlier decision, and a new one comes out alike.
        expect((await gate({ baseline_id: p.baselineId, case_runs: p.candidates })).body).toMatchObject({ status: "PASS", gate_id: p.passGate, repeated: true });
        expect((await gate({ baseline_id: p.baselineId, case_runs: p.candidates, candidate_ref: "again" })).body).toMatchObject({ status: "PASS", exit_code: 0, repeated: false });
        expect((await gate({ baseline_id: p.baselineId, case_runs: p.candidates.map((c) => ({ ...c, case_id: c.case_id === "a" ? "b" : "a" })) })).body.exit_code).not.toBe(0);
        const run = await inlinePayloads((await getCanonicalRun(p.runId))!);
        expect((await runHostReplay({ source: run, adapter: host })).status).toBe("MATCHED");

        expect((await verifyStore()).problems).toEqual([]);
        expect(await listCredentials(p.project.id)).toEqual([]);
        expect((await getIntegrationStore().getIntegrationByProjectId(p.project.id))?.ingestKeyHash).toBeUndefined();
        await ProjectStore.rotateIngestKey(p.project.id); // the documented first step on the new server
      }, 60_000);

      it.skipIf(!BACKENDS.includes(to))(`leaves ${to} as it came`, async () => {
        const useTarget = await stores.create(to);
        await useTarget();
        await bring(archive);
        const again = (await exportOf(p.project.id)).body;
        for (const e of archive.entries) expect(again.entries.find((x) => x.kind === e.kind && x.id === e.id)?.data).toEqual(e.data);
        expect(content(again)).toEqual(content(archive));
        expect(again.project).toEqual(archive.project);
        expect(again.origins).toMatchObject([{ archive_digest: archive.digest, exported_at: archive.exported_at }]);
      }, 60_000);
    }

    it("comes back after it was deleted here", async () => {
      const useTarget = await stores.create(from);
      await useTarget();
      await bring(archive);
      await ProjectDeletionManager.confirmDelete(p.project.id, p.project.id);
      expect(await getCanonicalRun(p.runId)).toBeNull();
      expect(await bring(archive)).toMatchObject({ status: 201, body: { status: "IMPORTED" } });
      expect((await view(p)).decisions).toEqual(before.decisions);
    }, 60_000);

    describe("is refused, with nothing stored,", () => {
      let useTarget: () => Promise<void>;
      beforeAll(async () => { useTarget = await stores.create(from); await useTarget(); });
      const refuse = async (bad: unknown, status: number, error: string) => {
        const { status: got, body } = await bring(bad);
        expect([got, body.error, body.message]).toEqual([status, error, expect.any(String)]);
        expect(await getRunStore().listRuns({ projectId: p.project.id })).toEqual([]);
        for (const kind of RECORD_KINDS) expect([kind, (await collectionOf(kind).records()).size]).toEqual([kind, 0]);
        expect(await getIntegrationStore().getIntegrationByProjectId(p.project.id)).toBeNull();
      };
      const raw = async (text: string) => {
        const req = new Request("http://127.0.0.1:3000/api/project-imports", { method: "POST", headers: { host: "127.0.0.1:3000", "x-reeprov-key": OWNER }, body: text });
        return answer(await importPost(req));
      };

      it("when it was cut short or is something else", async () => {
        expect(await raw(JSON.stringify(archive).slice(0, -500))).toMatchObject({ status: 422, body: { error: "archive_malformed" } });
        expect(await raw("")).toMatchObject({ status: 422, body: { error: "archive_malformed" } });
        expect(await raw(`${"[".repeat(5_000)}${"]".repeat(5_000)}`)).toMatchObject({ status: 422, body: { error: "archive_malformed" } });
        for (const other of [[], null, { format: "zip" }]) await refuse(other, 422, "archive_malformed");
        await refuse({ version: "1.0.0", exportedAt: "x", runs: [] }, 422, "archive_version_unsupported");
        await refuse({ ...archive, version: "3.0" }, 422, "archive_version_unsupported");
        await refuse({ ...archive, extra: 1 }, 422, "archive_malformed");
      });

      it("when a record was changed, removed or added", async () => {
        const changed = structuredClone(archive);
        (changed.entries.find((e) => e.kind === "gate_result")!.data as { status: string }).status = "PASS_FORGED";
        await refuse(changed, 422, "archive_corrupted");
        await refuse({ ...archive, entries: archive.entries.slice(1) }, 422, "archive_corrupted");
        await refuse({ ...archive, entries: [...archive.entries, archive.entries[0]] }, 422, "archive_malformed");
        await refuse({ ...archive, exported_at: "2020-01-01T00:00:00.000Z" }, 422, "archive_corrupted");
      });

      it("when the checksums were made to fit, but the records do not", async () => {
        const drop = (kind: string) => reseal(archive, (a) => { a.entries = a.entries.filter((e) => e.kind !== kind); });
        await refuse(drop("payload"), 422, "archive_incomplete");
        await refuse(drop("baseline"), 422, "archive_incomplete");
        await refuse(drop("eval_dataset"), 422, "archive_incomplete");
        await refuse(reseal(archive, (a) => { a.entries.push(entryOf("run", "../../x", a.entries.find((e) => e.kind === "run")!.data)); }), 422, "archive_malformed");
        await refuse(reseal(archive, (a) => { a.entries.push(entryOf("project_credentials", "x", {})); }), 422, "archive_malformed");
        await refuse(reseal(archive, (a) => { a.project.projectId = "another"; }), 422, "archive_malformed");
        await refuse(reseal(archive, (a) => { a.entries.find((e) => e.kind === "payload")!.data = { content: "other" }; }), 422, "archive_corrupted");
        await refuse(reseal(archive, (a) => { (a.entries.find((e) => e.kind === "investigation")!.data as { title: string }).title = `ghp_${"a1".repeat(20)}`; }), 422, "archive_holds_secret");
      });

      it("when a signature is for something else", async () => {
        type Replay = { result: { status: string; attribution: { signed: { envelope: Record<string, unknown> }; public_key: string; stored_content: string } } };
        const replay = (a: ProjectArchive) => a.entries.find((e) => e.kind === "replay")!.data as Replay;
        await refuse(reseal(archive, (a) => { replay(a).result.status = "DIVERGED"; }), 422, "archive_signature_invalid");
        await refuse(reseal(archive, (a) => { replay(a).result.status = "DIVERGED"; replay(a).result.attribution.stored_content = "CHANGED_BY_REDACTION"; }), 422, "archive_signature_invalid");
        await refuse(reseal(archive, (a) => { replay(a).result.attribution.public_key = generateRunnerKey().publicKeyPem; }), 422, "archive_signature_invalid");
        // Properly signed by a known key, but for another project and another recording.
        for (const field of ["project_id", "run_id"]) {
          await refuse(reseal(archive, (a) => {
            const { attribution } = replay(a).result;
            const { key_id: _k, issued_at: _i, envelope_version: _v, ...rest } = attribution.signed.envelope;
            attribution.signed = signEnvelope({ ...rest, [field]: "another" } as never, readPrivateKey(p.project.privateKey)) as never;
          }), 422, "archive_signature_invalid");
        }
        await refuse(reseal(archive, (a) => {
          const key = a.entries.find((e) => e.kind === "runner_key")!.data as { public_key: string };
          key.public_key = generateRunnerKey().publicKeyPem;
        }), 422, "archive_malformed");
      });

      it("when it is larger than the server accepts", async () => {
        process.env["REEPROV_MAX_ARCHIVE_MB"] = "0.01";
        try {
          await refuse(archive, 413, "archive_too_large");
        } finally {
          delete process.env["REEPROV_MAX_ARCHIVE_MB"];
        }
      });

      it("when an id is taken here", async () => {
        await storeRun(p.runId, "somebody-else");
        const suite = archive.entries.find((e) => e.kind === "eval_suite")!;
        await collectionOf("eval_suite").insertNew({ ...(suite.data as object), name: "another suite" });
        const { status, body } = await bring(archive);
        expect([status, body.error]).toEqual([409, "import_conflict"]);
        expect(body.conflicts).toEqual([`run '${p.runId}'`, `eval_suite '${suite.id}'`]);
        expect((await getRunStore().listRuns()).map((r) => r.project_id)).toEqual(["somebody-else"]);
        expect((await getCanonicalRun(p.runId))!.identity.project_id).toBe("somebody-else");
        expect((await collectionOf("baseline").records()).size).toBe(0);
        expect((await verifyStore()).problems).toEqual([]);
      });

      it("when the project exists here", async () => {
        const useOther = await stores.create(from);
        await useOther();
        await ProjectStore.createProject({ id: p.project.id, name: "mine" });
        expect(await bring(archive)).toMatchObject({ status: 409, body: { error: "project_exists" } });
        expect((await ProjectStore.getProject(p.project.id))!.name).toBe("mine");
        await useTarget();
      });
    });

    it("names what its source had lost, and says so again on arrival", async () => {
      const useTarget = await stores.create(from);
      await useTarget();
      await bring(archive);
      await getRunStore().deleteRun(p.candidates[0]!.run_id);
      const reduced = (await exportOf(p.project.id)).body;
      expect(reduced.missing_references).toContainEqual({ from: { kind: "gate_result", id: p.passGate }, to: { kind: "run", id: p.candidates[0]!.run_id } });
      const second = await stores.create(from);
      await second();
      expect((await bring(reduced)).status).toBe(201);
      // The decision is still there and no longer authorizes anything.
      expect((await readGate(p.passGate)).body).toMatchObject({ gateResult: { status: "PASS" }, current: false, authorizes_release: false });
      await refuseUndeclared(reduced);
    }, 60_000);

    const refuseUndeclared = async (reduced: ProjectArchive) => {
      const target = await stores.create(from);
      await target();
      expect((await bring(reseal(reduced, (a) => { a.missing_references = []; }))).body.error).toBe("archive_incomplete");
    };

    it("arrives with two thousand runs in one transaction", async () => {
      const useTarget = await stores.create(from);
      await useTarget();
      const { data } = archive.entries.find((e) => e.kind === "run" && e.id.startsWith("base-a"))!;
      const many = reseal(archive, (a) => {
        for (let i = 0; i < 2_000; i++) a.entries.push(entryOf("run", `many-${i}`, JSON.parse(JSON.stringify(data).replaceAll((data as { saved: { runRecord: { run_id: string } } }).saved.runRecord.run_id, `many-${i}`))));
      });
      expect((await bring(many)).status).toBe(201);
      expect((await getRunStore().listRuns({ projectId: p.project.id }))).toHaveLength(archive.counts["run"]! + 2_000);
      expect((await readGate(p.passGate)).body.current).toBe(true);
      expect(content((await exportOf(p.project.id)).body)).toEqual(content(many));
    }, 180_000);

    it("lets registered runners go on, and nobody else", async () => {
      const useTarget = await stores.create(from);
      await useTarget();
      await bring(archive);
      const replay = await replayOf((await getCanonicalRun(p.runId))!);
      expect(replay.status).toBe("MATCHED");
      const revoked = archive.entries.filter((e) => e.kind === "runner_key").map((e) => e.data as { revoked_at?: string; public_key: string; project_id: string });
      expect(revoked.filter((k) => k.revoked_at)).toHaveLength(1);
      await expect(registerRunnerKey({ projectId: p.project.id, name: "again", publicKey: revoked.find((k) => k.revoked_at)!.public_key })).rejects.toThrow(/revoked/);
    });
  });
}

it("every collection of the store is either in an archive or left out for a stated reason", () => {
  const archived = RECORD_KINDS.map((kind) => collectionOf(kind).name);
  expect(collections.map((c) => c.name).filter((name) => !archived.includes(name)).sort()).toEqual(Object.keys(NOT_ARCHIVED).sort());
});
