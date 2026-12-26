/**
 * The boundary contract: the only place that decides what a boundary record
 * from outside means. HTTP ingest, the SDKs, the capture adapters and the host
 * runner all pass through `parseBoundaryRecord`.
 *
 * - Every field has a camelCase and a snake_case name with the same meaning.
 * - Two names of one field with different values are rejected, never ranked.
 * - A field the contract does not know is rejected. Extra data belongs in `metadata`.
 * - A record that lacks replay evidence is stored as observation, classified
 *   NON_REPLAYABLE, and the answer says what is missing.
 * - `null` means "not set", except in `input` and `output`, where it is a value.
 */

import { replayabilityClassSchema, sideEffectClassSchema } from "../contracts/replay";
import { canonicalJsonStringify } from "./hashing";
import type { RawBoundaryInput } from "./types";

export const BOUNDARY_CONTRACT_VERSION = "1.0";

type Kind = "string" | "number" | "integer" | "boolean" | "object" | "any" | readonly string[];

const STATUSES = ["completed", "failed", "pending", "interrupted", "skipped"] as const;

/** Canonical field -> accepted names (first is canonical) and value kind. */
const FIELDS = {
  runId: [["runId", "run_id"], "string"],
  boundaryId: [["boundaryId", "boundary_id"], "string"],
  sequenceIndex: [["sequenceIndex", "sequence_index"], "integer"],
  boundaryType: [["boundaryType", "boundary_type", "type", "kind"], "string"],
  name: [["name", "toolName", "tool_name", "model", "operation", "url"], "string"],
  stepId: [["stepId", "step_id"], "string"],
  nodeId: [["nodeId", "node_id"], "string"],
  startedAt: [["startedAt", "started_at"], "string"],
  completedAt: [["completedAt", "completed_at"], "string"],
  durationMs: [["durationMs", "duration_ms"], "number"],
  status: [["status"], STATUSES],
  input: [["input"], "any"],
  inputSummary: [["inputSummary", "input_summary"], "string"],
  output: [["output"], "any"],
  outputSummary: [["outputSummary", "output_summary"], "string"],
  error: [["error"], "object"],
  dependencyIdentity: [["dependencyIdentity", "dependency_identity"], "string"],
  declaredSideEffectClass: [["declaredSideEffectClass", "declared_side_effect_class"], sideEffectClassSchema.options],
  declaredReplayability: [["declaredReplayability", "declared_replayability"], replayabilityClassSchema.options],
  isIdempotent: [["isIdempotent", "is_idempotent"], "boolean"],
  idempotencyKey: [["idempotencyKey", "idempotency_key"], "string"],
  traceCorrelationId: [["traceCorrelationId", "trace_correlation_id"], "string"],
  linkedModelInvocationId: [["linkedModelInvocationId", "linked_model_invocation_id"], "string"],
  linkedToolInvocationId: [["linkedToolInvocationId", "linked_tool_invocation_id"], "string"],
  linkedRetrievalOperationId: [["linkedRetrievalOperationId", "linked_retrieval_operation_id"], "string"],
  linkedMemoryOperationId: [["linkedMemoryOperationId", "linked_memory_operation_id"], "string"],
  metadata: [["metadata"], "object"],
} as const satisfies Record<string, readonly [readonly string[], Kind]>;

type Field = keyof typeof FIELDS;

/** Names seen in the wild that mean something else here. */
const HINTS: Record<string, string> = {
  arguments: "input", args: "input", parameters: "input", prompt: "input", messages: "input",
  result: "output", response: "output", results: "output",
  side_effect_class: "declared_side_effect_class", sideEffectClass: "declaredSideEffectClass",
  permission_class: "declared_side_effect_class", permissionClass: "declaredSideEffectClass",
  replayability: "declared_replayability", latency_ms: "duration_ms", id: "boundary_id",
};
const ERROR_KEYS = new Set(["message", "code", "details", "stack"]);
const FIELD_OF = new Map<string, Field>(
  (Object.keys(FIELDS) as Field[]).flatMap((field) => FIELDS[field][0].map((alias) => [alias, field] as const)),
);

/** Accepted names per canonical field, for documentation and tests. */
export const BOUNDARY_FIELD_ALIASES: Readonly<Record<Field, readonly string[]>> = Object.fromEntries(
  (Object.keys(FIELDS) as Field[]).map((field) => [field, FIELDS[field][0]]),
) as unknown as Record<Field, readonly string[]>;

export class BoundaryContractError extends Error {
  constructor(public readonly code: string, public readonly detail: string) {
    super(`${code}: ${detail}`);
    this.name = "BoundaryContractError";
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function matches(kind: Kind, value: unknown): boolean {
  if (typeof kind !== "string") return kind.includes(value as string);
  switch (kind) {
    case "any": return true;
    case "object": return isPlainObject(value);
    case "integer": return Number.isInteger(value) && (value as number) >= 0;
    case "string": return typeof value === "string" && value.length > 0;
    default: return typeof value === kind;
  }
}

const INVALID_CODES: Partial<Record<Field, string>> = { boundaryId: "INVALID_BOUNDARY_ID", sequenceIndex: "INVALID_SEQUENCE", runId: "MISSING_RUN_ID" };

export const isCheckpointType = (type: string | undefined): boolean => type?.toLowerCase().trim() === "checkpoint";

/** Returns the record under its canonical camelCase names, or throws a BoundaryContractError. */
export function parseBoundaryRecord(raw: unknown): RawBoundaryInput {
  if (!isPlainObject(raw)) throw new BoundaryContractError("INVALID_BOUNDARY", "A boundary must be a JSON object.");
  const record: Record<string, unknown> = {};
  const usedName: Partial<Record<Field, string>> = {};
  const unknown: string[] = [];

  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || (value === null && key !== "input" && key !== "output")) continue;
    const field = FIELD_OF.get(key);
    if (!field) {
      unknown.push(key);
      continue;
    }
    if (field in record) {
      if (canonicalJsonStringify(record[field]) !== canonicalJsonStringify(value)) {
        throw new BoundaryContractError("CONFLICTING_ALIASES", `"${usedName[field]}" and "${key}" are two names of one field and have different values. Send one.`);
      }
      continue;
    }
    if (!matches(FIELDS[field][1], value)) {
      const kind: Kind = FIELDS[field][1];
      const expected = typeof kind === "string"
        ? { integer: "a non-negative integer", string: "a non-empty string", number: "a number", boolean: "true or false", object: "an object", any: "" }[kind]
        : `one of ${kind.join(", ")}`;
      throw new BoundaryContractError(INVALID_CODES[field] ?? "INVALID_FIELD", `"${key}" must be ${expected}.`);
    }
    record[field] = value;
    usedName[field] = key;
  }

  const type = record["boundaryType"] as string | undefined;
  // A legacy checkpoint event may carry its state under `state`.
  if (isCheckpointType(type) && unknown.includes("state")) {
    record["output"] ??= raw["state"];
    unknown.splice(unknown.indexOf("state"), 1);
  }
  if (unknown.length > 0) {
    const named = unknown.map((key) => (HINTS[key] ? `"${key}" (use "${HINTS[key]}")` : `"${key}"`)).join(", ");
    throw new BoundaryContractError("UNKNOWN_FIELD", `${named} is not part of the boundary contract. Put extra data in "metadata".`);
  }
  if (type === undefined) {
    throw new BoundaryContractError("MISSING_BOUNDARY_TYPE", 'Set "boundary_type", for example "tool_call" or "model_call".');
  }
  if (record["name"] === undefined && !isCheckpointType(type)) {
    throw new BoundaryContractError("MISSING_NAME", 'Set "name" to the tool, "provider/model" or service that was called.');
  }

  const error = record["error"] as Record<string, unknown> | undefined;
  if (error) {
    const extra = Object.keys(error).filter((key) => !ERROR_KEYS.has(key));
    if (typeof error["message"] !== "string") throw new BoundaryContractError("INVALID_FIELD", '"error.message" must be a string.');
    if (extra.length > 0) throw new BoundaryContractError("UNKNOWN_FIELD", `"error.${extra[0]}" is not part of the boundary contract. Use "error.details".`);
    // A stack trace is not evidence of what the agent observed and names local paths: it is not kept.
    const { stack: _stack, ...kept } = error;
    record["error"] = Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== null && value !== undefined));
  }
  return record as unknown as RawBoundaryInput;
}

/** What a record lacks to be replay evidence. Empty when nothing is missing. */
export function missingReplayEvidence(record: RawBoundaryInput): string[] {
  const missing: string[] = [];
  if (record.input === undefined) {
    missing.push('MISSING_INPUT: no "input" was sent, so a replay cannot check the call. Send null if the call has no arguments.');
  }
  if (record.status === "pending") {
    missing.push('OUTCOME_UNKNOWN: status is "pending", so what the agent received is not known.');
  } else if (record.output === undefined && !record.error) {
    missing.push('MISSING_OUTPUT: neither "output" nor "error" was sent, so there is nothing to substitute. Send null if the call returned nothing.');
  }
  return missing;
}
