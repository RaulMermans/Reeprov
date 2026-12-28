/**
 * The project archive: one JSON document with everything a project's decisions
 * are made from. `docs/operations/project-portability.md` is the contract.
 *
 * It holds no paths and nothing is unpacked, so there is no file name to
 * escape with. Each entry carries its own checksum and `digest` covers all of
 * them. That detects damage. It is no proof of origin: whoever can write an
 * archive can write its digest too.
 */

import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { SECRET_PATTERNS } from "@/lib/core/capture/redaction";
import { hashPayload } from "@/lib/core/capture/hashing";

export const ARCHIVE_FORMAT = "reeprov.project";
export const ARCHIVE_VERSION = "2.0";
const DEFAULT_MAX_MB = 128;
const MAX_ENTRIES = 200_000;
const MAX_DEPTH = 100;

const id = z.string().min(1).max(500);
export const entryKeySchema = z.object({ kind: z.string().min(1).max(40), id }).strict();
export type EntryKey = z.infer<typeof entryKeySchema>;

/** A project's own record, without its ingest key's hash and preview and without the server's internal id. */
export const archivedProjectSchema = z.object({
  projectId: id,
  projectName: z.string().max(1000),
  description: z.string().optional(),
  defaultWorkflowId: z.string().optional(),
  repositoryUrl: z.string().optional(),
  language: z.enum(["typescript", "python", "other"]).optional(),
  framework: z.string().optional(),
  status: z.enum(["configured", "waiting_for_first_event", "receiving_events", "stale", "error"]),
  mode: z.enum(["static_only", "trace_sdk", "manual_trace_import", "gateway_future"]),
  lastEventAt: z.iso.datetime().optional(),
  lastRunId: z.string().optional(),
  lastRunStatus: z.string().optional(),
  runCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).strict();
export type ArchivedProject = z.infer<typeof archivedProjectSchema>;

/** Where a project's records came from, oldest first. */
export const originSchema = z.object({ archive_digest: z.string(), exported_at: z.string(), imported_at: z.string() }).strict();
export type Origin = z.infer<typeof originSchema>;

export const archiveSchema = z.object({
  format: z.literal(ARCHIVE_FORMAT),
  version: z.literal(ARCHIVE_VERSION),
  exported_at: z.iso.datetime(),
  source: z.object({ reeprov_version: z.string().max(100), backend: z.enum(["files", "postgres"]) }).strict(),
  digest: z.string(),
  project: archivedProjectSchema,
  origins: z.array(originSchema).max(1000),
  /** Records that others refer to and that the source store did not have. */
  missing_references: z.array(z.object({ from: entryKeySchema, to: entryKeySchema }).strict()),
  /** What the exporter left out because it could not vouch for it. Empty unless the owner accepted that. */
  omitted: z.array(z.object({ kind: z.string(), id: z.string(), reason: z.string() }).strict()),
  counts: z.record(z.string(), z.number().int()),
  entries: z.array(z.object({ kind: z.string().min(1).max(40), id, sha256: z.string(), data: z.unknown() }).strict()).max(MAX_ENTRIES),
}).strict();
export type ProjectArchive = z.infer<typeof archiveSchema>;
export type ArchiveEntry = ProjectArchive["entries"][number];

export const refused = (code: string, message: string, status = 422) => new ApiError(status, code, message, true);
export const keyText = (key: EntryKey) => `${key.kind} '${key.id}'`;

/** What JSON drops does not count, as in every stored record. */
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export const entryOf = (kind: string, id: string, value: unknown): ArchiveEntry => {
  const data = plain(value);
  return { kind, id, sha256: hashPayload(data), data };
};

export function archiveDigest(archive: Omit<ProjectArchive, "digest">): string {
  const { entries, ...rest } = archive;
  return hashPayload({ ...plain(rest), entries: entries.map((e) => [e.kind, e.id, e.sha256]) });
}

export function countKinds(entries: ReadonlyArray<{ kind: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { kind } of entries) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

/** Bytes an archive may have. Hosts often allow less per request; see the portability guide. */
export function maxArchiveBytes(env: NodeJS.ProcessEnv = process.env): number {
  const wanted = Number(env["REEPROV_MAX_ARCHIVE_MB"]);
  return (Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, 400) : DEFAULT_MAX_MB) * 1024 * 1024;
}

/** Visits every string and key without recursion, so that depth cannot exhaust the stack. */
function inspect(root: unknown, visit: (text: string) => void): void {
  const open: Array<[value: unknown, depth: number]> = [[root, 0]];
  while (open.length > 0) {
    const [value, depth] = open.pop()!;
    if (typeof value === "string") visit(value);
    if (typeof value !== "object" || value === null) continue;
    if (depth >= MAX_DEPTH) throw refused("archive_malformed", `The archive nests values more than ${MAX_DEPTH} levels deep.`);
    if (Array.isArray(value)) for (const item of value) open.push([item, depth + 1]);
    else {
      for (const [key, item] of Object.entries(value)) {
        if (key === "__proto__") throw refused("archive_malformed", "The archive uses a reserved property name.");
        open.push([item, depth + 1]);
      }
    }
  }
}

/** Whether a value holds something that has the form of a credential. Never says what. */
export function holdsSecret(value: unknown): boolean {
  let found = false;
  inspect(value, (text) => {
    found ||= SECRET_PATTERNS.some(({ pattern, replacement }) => text.replace(pattern, replacement) !== text);
  });
  return found;
}

/** Reads an archive and checks everything that needs no store. */
export function readArchive(text: string): ProjectArchive {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw refused("archive_malformed", "The archive is not valid JSON. It may be incomplete; export it again.");
  }
  inspect(value, () => undefined);
  const head = value as { format?: unknown; version?: unknown; exportedAt?: unknown; runs?: unknown } | null;
  if (head?.format !== ARCHIVE_FORMAT) {
    if (head?.version === "1.0.0" && head.runs) throw refused("archive_version_unsupported", "This is an export of version 1.0.0. It lacks large payloads, replays and decisions and cannot be imported. Export the project again with this release.");
    throw refused("archive_malformed", "This is not a Reeprov project archive.");
  }
  if (head.version !== ARCHIVE_VERSION) {
    throw refused("archive_version_unsupported", `The archive has version ${JSON.stringify(head.version)?.slice(0, 20)}; this release reads ${ARCHIVE_VERSION}.`);
  }
  const parsed = archiveSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw refused("archive_malformed", `The archive does not have the expected structure: ${issue.path.join(".")}: ${issue.message}`);
  }
  const archive = parsed.data;
  const seen = new Set<string>();
  for (const entry of archive.entries) {
    const name = `${entry.kind}\n${entry.id}`;
    if (seen.has(name)) throw refused("archive_malformed", `The archive holds ${keyText(entry)} twice.`);
    seen.add(name);
    if (hashPayload(entry.data) !== entry.sha256) throw refused("archive_corrupted", `The content of ${keyText(entry)} does not match its checksum.`);
  }
  const { digest, ...rest } = archive;
  if (archiveDigest(rest) !== digest) throw refused("archive_corrupted", "The archive does not match its digest: something was changed, added or removed.");
  if (hashPayload(countKinds(archive.entries)) !== hashPayload(archive.counts)) throw refused("archive_corrupted", "The archive does not hold as many records as it says.");
  return archive;
}
