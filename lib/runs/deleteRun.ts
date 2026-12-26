/** Deletes one run with everything that is stored under its id, in one store transaction. */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { contentHashesIn, releaseContent } from "@/lib/core/capture/contentStore";
import type { RunArtifact } from "@/lib/core/contracts/runArtifact";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { faultPoint } from "@/lib/storage/faultPoint";
import { fileKey, removeOwnedJson } from "@/lib/storage/fileKey";
import { rememberDeleted } from "@/lib/storage/recordCollection";
import { readStored, removeStored, storeRoot, withRunTransaction } from "@/lib/storage/storeTransaction";
import { removeSavedRun } from "./runStore";

const runIdOf = (artifact: RunArtifact) => artifact?.identity?.run_id;

export async function deleteStoredRun(runId: string): Promise<boolean> {
  return withRunTransaction(runId, async () => {
    const dir = join(storeRoot(), "runs");
    const quarantine = join(storeRoot(), "quarantine");
    const quarantined = (await readdir(quarantine).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${fileKey(runId)}.canonical.json`)).map((name) => join(quarantine, name));
    // The text, not the record: a damaged run also names its payloads.
    const texts = await Promise.all([join(dir, `${fileKey(runId)}.canonical.json`), ...quarantined, ...legacyNames(dir, runId)]
      .map((path) => readStored(path).catch(() => "")));
    let deleted = false;
    if (hasDatabaseUrl()) {
      const sql = getDb();
      const rows = await sql`
        SELECT artifact_data::text AS text FROM ap_canonical_runs WHERE run_id = ${runId}
        UNION ALL SELECT data FROM ap_quarantined_records WHERE kind = 'ap_canonical_runs' AND id = ${runId}`;
      texts.push(...rows.map((row) => String(row["text"])));
      await sql`DELETE FROM ap_quarantined_records WHERE kind = 'ap_canonical_runs' AND id = ${runId}`;
      // ON DELETE CASCADE handles every table that belongs to the run.
      deleted = (await sql`DELETE FROM ap_runs WHERE run_id = ${runId}`).count > 0;
      if (deleted) await rememberDeleted(sql, "ap_runs", runId);
    }
    for (const path of quarantined) await removeStored(path);
    const canonical = await removeOwnedJson<RunArtifact>(dir, runId, ".canonical.json", runIdOf);
    const saved = await removeSavedRun(runId);
    faultPoint("project.deleting");
    await releaseContent(contentHashesIn(texts.join("\n")));
    return deleted || canonical || saved;
  });
}

/** Files of an earlier release that may hold this run. Naming a payload too many is harmless: it is only freed when unused. */
const legacyNames = (dir: string, runId: string): string[] =>
  [...new Set([runId.replace(/[^a-z0-9_@-]/gi, ""), runId.replace(/[^a-z0-9_-]/gi, "")])]
    .filter((name) => name.length > 0).map((name) => join(dir, `${name}.canonical.json`));
