/**
 * Whether an archive's records fit together. The exporter runs the same check
 * on what it wrote, so an archive that was handed out can be imported.
 */

import type { ResultAttribution } from "@/lib/core/attestation/attribution";
import { keyFingerprint, readPublicKey, resultDigest, verifyEnvelope, type RunnerResultType } from "@/lib/core/attestation/envelope";
import { registrationId } from "@/lib/core/attestation/registry";
import { computeSha256, hashPayload } from "@/lib/core/capture/hashing";
import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";
import { evalResultSchema, runRecordSchema, toolCallRecordSchema, traceEventSchema } from "@/lib/proof-layer/schemas";
import { z } from "zod";
import { holdsSecret, keyText, refused, type ArchiveEntry, type ProjectArchive } from "./format";
import { collectionOf, missingReferences, noRecords, payloadsOf, RECORD_KINDS, selectProject, type ArchivedRun, type RecordKind, type Records } from "./kinds";

const at = z.iso.datetime({ offset: true });
const archivedRunSchema = z.object({
  saved: z.object({
    runRecord: runRecordSchema,
    traceEvents: z.array(traceEventSchema),
    toolCalls: z.array(toolCallRecordSchema),
    evalResults: z.array(evalResultSchema),
    artifactRefs: z.array(z.string()),
    createdAt: at,
    updatedAt: at,
  }).strict(),
  canonical: runArtifactSchema.nullable(),
}).strict();
const payloadSchema = z.object({ content: z.string() }).strict();

export interface ProjectContents {
  runs: Map<string, ArchivedRun>;
  payloads: Map<string, string>;
  records: Records;
}

function open<T>(entry: ArchiveEntry, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    const issue = error.issues[0]!;
    throw refused("archive_malformed", `${keyText(entry)} does not have the structure that this release expects: ${issue.path.join(".")}: ${issue.message}`);
  }
}

/** Reads one entry. Throws when it is not a record of this kind with this id, or holds a credential. */
export function readEntry(projectId: string, entry: ArchiveEntry, into: ProjectContents): void {
  if (holdsSecret(entry.data)) throw refused("archive_holds_secret", `${keyText(entry)} holds text that has the form of a credential. Remove it at the source and export again.`);
  const wrongId = () => refused("archive_malformed", `${keyText(entry)} is filed under another record's id.`);
  if (entry.kind === "payload") {
    const { content } = open(entry, () => payloadSchema.parse(entry.data));
    if (computeSha256(content) !== entry.id) throw refused("archive_corrupted", `The content of ${keyText(entry)} is not the content it names.`);
    into.payloads.set(entry.id, content);
  } else if (entry.kind === "run") {
    const run = open(entry, () => archivedRunSchema.parse(entry.data)) as ArchivedRun;
    const { runRecord, traceEvents, toolCalls, evalResults } = run.saved;
    if (runRecord.run_id !== entry.id || (run.canonical && run.canonical.identity.run_id !== entry.id)) throw wrongId();
    if (runRecord.project_id !== projectId || (run.canonical && run.canonical.identity.project_id !== projectId)) {
      throw refused("archive_malformed", `${keyText(entry)} belongs to another project.`);
    }
    if ([...traceEvents, ...toolCalls, ...evalResults].some((r) => r.run_id !== entry.id)) throw refused("archive_malformed", `${keyText(entry)} holds events of another run.`);
    into.runs.set(entry.id, run);
  } else if ((RECORD_KINDS as string[]).includes(entry.kind)) {
    const kind = entry.kind as RecordKind;
    const { id, record } = open(entry, () => collectionOf(kind).parse(entry.data));
    if (id !== entry.id) throw wrongId();
    (into.records[kind] as Map<string, unknown>).set(id, record);
  } else {
    throw refused("archive_malformed", `This release does not know records of the kind '${entry.kind.slice(0, 40)}'.`);
  }
}

/**
 * A signature is kept, never made. It must be by the key it names, over this
 * very result, project and run. Whether the baseline is still what the runner
 * saw is not decided here: evidence can arrive after a replay, and every
 * decision checks its input again.
 */
function checkSignature(what: string, projectId: string, attribution: ResultAttribution | undefined, expected: { type: RunnerResultType; id: string; runId: string | undefined; content?: unknown }): void {
  if (attribution?.status !== "SIGNED") return;
  const refuse = (reason: string) => refused("archive_signature_invalid", `The signature of ${what} does not hold: ${reason}.`);
  const { signed, public_key } = attribution;
  const { envelope } = signed;
  let valid = false;
  try {
    const key = readPublicKey(public_key);
    valid = keyFingerprint(key) === envelope.key_id && verifyEnvelope(signed, key);
  } catch {
    // not a key
  }
  if (!valid) throw refuse("it was not made with the key it names");
  if (envelope.project_id !== projectId) throw refuse("it is for another project");
  if (envelope.result_type !== expected.type || envelope.result_id !== expected.id) throw refuse("it is for another result");
  if (envelope.run_id !== expected.runId) throw refuse("it is for another recording");
  if (expected.content === undefined || resultDigest(expected.content) === envelope.result_digest) return;
  if (attribution.stored_content === "AS_SIGNED") throw refuse("the result is not what was signed");
  if (!JSON.stringify(expected.content).includes("[REDACTED")) throw refuse("the result differs from what was signed, and not by redaction");
}

export function checkContents(archive: Pick<ProjectArchive, "project" | "entries" | "missing_references">): ProjectContents {
  const projectId = archive.project.projectId;
  const contents: ProjectContents = { runs: new Map(), payloads: new Map(), records: noRecords() };
  if (holdsSecret(archive.project)) throw refused("archive_holds_secret", "The project's own fields hold text that has the form of a credential.");
  for (const entry of archive.entries) readEntry(projectId, entry, contents);
  const { runs, payloads, records } = contents;

  const mine = selectProject(projectId, records, runs);
  for (const kind of RECORD_KINDS) {
    for (const id of records[kind].keys()) if (!mine[kind].has(id)) throw refused("archive_malformed", `${kind} '${id}' does not belong to the project.`);
  }
  const named = new Set([...runs.values()].flatMap(payloadsOf));
  for (const id of payloads.keys()) if (!named.has(id)) throw refused("archive_malformed", `payload '${id}' is not used by any run.`);

  if (hashPayload(missingReferences(records, runs, payloads)) !== hashPayload(archive.missing_references)) {
    throw refused("archive_incomplete", "The archive lacks records that its other records refer to, and does not say so. It was changed after the export.");
  }

  for (const key of records.runner_key.values()) {
    let fingerprint: string | undefined;
    try {
      fingerprint = keyFingerprint(readPublicKey(key.public_key));
    } catch {
      // answered below
    }
    if (fingerprint !== key.key_id || registrationId(projectId, key.key_id) !== key.registration_id) {
      throw refused("archive_malformed", `runner_key '${key.registration_id}' does not match its key.`);
    }
  }
  for (const [id, { result }] of records.replay) {
    const { attribution, ...content } = result;
    checkSignature(`replay '${id}'`, projectId, attribution, { type: "HOST_REPLAY", id, runId: result.source_run_id, content });
  }
  for (const [id, { canonical }] of runs) {
    checkSignature(`run '${id}'`, projectId, canonical?.provenance.attribution, { type: "HOST_FORK", id, runId: canonical?.lineage?.parent_run_id });
  }
  return contents;
}
