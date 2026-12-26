/**
 * Canonical Boundary Resolver for Deterministic Offline Replay.
 *
 * The only component that answers a call from recorded evidence:
 * - Strict cursor ordering without fuzzy substring ambiguity.
 * - Exact dependency identity matching (provider:model, tool:name, retrieval:service).
 * - Cryptographic input hash verification.
 * - Side-effect safety: substituted recorded output is permitted, but live external
 *   execution is strictly forbidden.
 * - Content-addressed payload retrieval with hash verification.
 * - A recorded failure is evidence too: it comes back as `failure`, and the
 *   driver must raise it in the host as the same error (`outputOrThrow`).
 */

import type { ExecutionBoundary, BoundaryType } from "../contracts/replay";
import type { RunArtifact } from "../contracts/runArtifact";
import { hashPayload } from "../capture/hashing";
import { sanitizePayload } from "../capture/redaction";
import { getContentStore } from "../capture/contentStore";
import { HostCallError } from "../../../packages/client-typescript/src/host";
import type { DivergenceType } from "./contracts";

export class BoundaryResolutionError extends Error {
  constructor(
    public readonly divergenceType: DivergenceType,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(`[BoundaryResolver: ${divergenceType}] ${message}`);
    this.name = "BoundaryResolutionError";
  }
}

export interface ResolveBoundaryRequest {
  expectedType: BoundaryType;
  name: string;
  dependencyIdentity?: string;
  input: unknown;
  sideEffectIntent?: "substitute_recorded" | "execute_live";
}

export interface ResolveBoundaryResponse {
  output: unknown;
  boundary: ExecutionBoundary;
  sideEffectSubstituted: boolean;
  liveSideEffectBlocked: boolean;
  inputVerification: "FULL" | "PARTIAL";
  /** PARTIAL when a sensitive value was removed, so the host does not get exactly what it got live. */
  outputVerification: "FULL" | "PARTIAL";
  /** Set when the recorded call failed: this is what the host must receive instead of `output`. */
  failure?: RecordedFailure;
}

export interface RecordedFailure {
  message: string;
  code?: string;
}

/** The failure that the agent received, or undefined when it received an output. */
export function recordedFailure(boundary: ExecutionBoundary): RecordedFailure | undefined {
  if (!boundary.error || boundary.output?.content !== undefined || boundary.output?.content_ref) return undefined;
  return { message: boundary.error.message, code: boundary.error.code };
}

/** What a sensitive-value scrub removed from the response: such a response is not what the agent received. */
export function responseWasRedacted(boundary: ExecutionBoundary): boolean {
  const failure = recordedFailure(boundary);
  if (failure) return failure.message.includes("[REDACTED");
  return boundary.output !== undefined && boundary.output.redaction_status !== "none";
}

export function outputOrThrow(response: ResolveBoundaryResponse): unknown {
  if (response.failure) throw new HostCallError(response.failure.message, response.failure.code);
  return response.output;
}

function isEquivalentType(expected: BoundaryType, actual: BoundaryType): boolean {
  if (expected === actual) return true;
  if (
    (expected === "retrieval_call" || expected === "retrieval_service") &&
    (actual === "retrieval_call" || actual === "retrieval_service")
  ) {
    return true;
  }
  return false;
}

export interface BoundaryResolverOptions {
  strict?: boolean;
  startCursor?: number;
  requireExactInputVerification?: boolean;
}

export class BoundaryResolver {
  private readonly boundaries: ExecutionBoundary[];
  private cursor = 0;
  private readonly startCursor: number;
  private substitutedCount = 0;
  private forkSubstitutedCount = 0;
  private readonly strict: boolean;
  private readonly requireExactInputVerification: boolean;
  private partiallyVerifiedCount = 0;

  constructor(source: RunArtifact | ExecutionBoundary[], options: BoundaryResolverOptions = {}) {
    this.boundaries = Array.isArray(source) ? [...source] : [...source.boundaries];
    this.boundaries.sort((a, b) => (a.sequence_index ?? 0) - (b.sequence_index ?? 0));
    this.strict = options.strict !== false;
    this.requireExactInputVerification = options.requireExactInputVerification === true;

    const start = options.startCursor ?? 0;
    if (start < 0 || start > this.boundaries.length) {
      throw new BoundaryResolutionError(
        "ORDER_MISMATCH",
        `INVALID_CURSOR: startCursor ${start} is out of range [0, ${this.boundaries.length}].`,
        { startCursor: start, totalBoundaries: this.boundaries.length }
      );
    }
    this.startCursor = start;
    this.cursor = start;
  }

  /**
   * Resolves a non-deterministic boundary against recorded execution evidence.
   */
  async resolve(request: ResolveBoundaryRequest): Promise<ResolveBoundaryResponse> {
    if (this.cursor >= this.boundaries.length) {
      throw new BoundaryResolutionError(
        "EXTRA_BOUNDARY",
        `Execution attempted unexpected boundary '${request.name}' (${request.expectedType}) at cursor ${this.cursor}, but no more recorded boundaries exist.`,
        {
          cursor: this.cursor,
          expectedBoundary: { type: request.expectedType, name: request.name },
          totalRecorded: this.boundaries.length,
        }
      );
    }

    const recorded = this.boundaries[this.cursor];

    // 1. Boundary Type Check
    // Where the requested call is recorded later, if anywhere. Tells a skipped or
    // reordered call from a new one; it does not change the classification.
    const recordedLaterAt = () => {
      const later = this.boundaries.findIndex((b, i) => i > this.cursor && isEquivalentType(request.expectedType, b.boundary_type) && this.matchesIdentity(request, b));
      return later === -1 ? {} : { requestedCallRecordedAt: later };
    };
    if (!isEquivalentType(request.expectedType, recorded.boundary_type)) {
      throw new BoundaryResolutionError(
        "BOUNDARY_TYPE_MISMATCH",
        `Boundary type mismatch at cursor ${this.cursor}. The host made a '${request.expectedType}' ('${request.name}'), the recording has a '${recorded.boundary_type}' ('${recorded.name}').`,
        {
          cursor: this.cursor,
          expectedType: request.expectedType,
          actualType: recorded.boundary_type,
          requested: request.name,
          recorded: recorded.name,
          boundaryId: recorded.boundary_id,
          ...recordedLaterAt(),
        }
      );
    }

    // 2. Identity Check (Dependency identity or exact name matching)
    const identityMatches = this.matchesIdentity(request, recorded);
    if (!identityMatches) {
      throw new BoundaryResolutionError(
        "BOUNDARY_IDENTITY_MISMATCH",
        `Boundary identity mismatch at cursor ${this.cursor}. The host called '${request.name}', the recording has '${recorded.name}'.`,
        {
          cursor: this.cursor,
          expected: { name: request.name, identity: request.dependencyIdentity },
          actual: { name: recorded.name, identity: recorded.dependency_identity },
          boundaryId: recorded.boundary_id,
          ...recordedLaterAt(),
        }
      );
    }

    // 3. Side-Effect Safety Model
    let sideEffectSubstituted = false;
    let liveSideEffectBlocked = false;

    const isSideEffecting =
      recorded.side_effect_class === "external_side_effect" ||
      recorded.side_effect_class === "destructive";

    if (isSideEffecting) {
      if (request.sideEffectIntent === "execute_live") {
        liveSideEffectBlocked = true;
        throw new BoundaryResolutionError(
          "SIDE_EFFECT_ATTEMPT_BLOCKED",
          `Boundary '${recorded.name}' attempted live external execution. Offline replay strictly forbids live mutation.`,
          {
            boundaryId: recorded.boundary_id,
            sideEffectClass: recorded.side_effect_class,
          }
        );
      }
      sideEffectSubstituted = true;
    }

    // 4. Input Hash Verification
    const inputWasRedacted = recorded.input.redaction_status !== "none" ||
      recorded.input.availability === "HASH_ONLY";
    const incomingHash = inputWasRedacted
      ? sanitizePayload(request.input, {
          modeOverride: recorded.input.availability === "HASH_ONLY" ? "STRUCTURE_ONLY" : "SAFE_CONTENT",
        }).persisted_hash
      : hashPayload(request.input);
    const expectedHash = recorded.content_hashes?.input_hash ?? recorded.input.hash;

    if (this.strict && expectedHash && incomingHash !== expectedHash) {
      throw new BoundaryResolutionError(
        "INPUT_HASH_MISMATCH",
        `Input hash mismatch for boundary '${recorded.name}'. Expected '${expectedHash}', received '${incomingHash}'. Inputs have diverged.`,
        {
          boundaryId: recorded.boundary_id,
          expectedHash,
          actualHash: incomingHash,
        }
      );
    }

    if (this.strict && !expectedHash) {
      throw new BoundaryResolutionError("INPUT_UNVERIFIABLE", `Recorded input hash is missing for boundary '${recorded.name}'.`);
    }
    if (this.strict && inputWasRedacted && this.requireExactInputVerification) {
      throw new BoundaryResolutionError(
        "INPUT_UNVERIFIABLE",
        `Sensitive input was removed for boundary '${recorded.name}'. Exact equality cannot be proven; use partial verification or recapture without sensitive input.`,
        { boundaryId: recorded.boundary_id }
      );
    }

    // 5. Output Payload Availability & Retrieval
    const outputWasRedacted = responseWasRedacted(recorded);
    if (outputWasRedacted && this.strict && this.requireExactInputVerification) {
      throw new BoundaryResolutionError(
        "OUTPUT_UNVERIFIABLE",
        `A sensitive value was removed from the recorded response of '${recorded.name}', so it is not what the agent received. Use partial verification or recapture without sensitive output.`,
        { boundaryId: recorded.boundary_id },
      );
    }
    const accept = (): Omit<ResolveBoundaryResponse, "output"> => {
      this.cursor++;
      if (inputWasRedacted || outputWasRedacted) this.partiallyVerifiedCount++;
      this.substitutedCount++;
      this.forkSubstitutedCount++;
      return {
        boundary: recorded,
        sideEffectSubstituted,
        liveSideEffectBlocked,
        inputVerification: inputWasRedacted ? "PARTIAL" : "FULL",
        outputVerification: outputWasRedacted ? "PARTIAL" : "FULL",
      };
    };
    const failure = recorded.replayability === "NON_REPLAYABLE" ? undefined : recordedFailure(recorded);
    if (failure) return { ...accept(), output: undefined, failure };

    if (
      recorded.captured_content_availability === "NOT_CAPTURED" ||
      recorded.captured_content_availability === "UNAVAILABLE" ||
      !recorded.output
    ) {
      throw new BoundaryResolutionError(
        "MISSING_PAYLOAD",
        `Recorded output payload is unavailable for boundary '${recorded.name}'.`,
        {
          boundaryId: recorded.boundary_id,
          availability: recorded.captured_content_availability,
        }
      );
    }

    let outputContent: unknown = recorded.output.content;

    if (outputContent === undefined && recorded.output.content_ref) {
      const contentStore = getContentStore();
      const rawBlob = await contentStore.get(recorded.output.content_ref);
      if (rawBlob !== null) {
        try {
          outputContent = JSON.parse(rawBlob);
        } catch {
          outputContent = rawBlob;
        }
      }
    }

    if (outputContent === undefined) {
      throw new BoundaryResolutionError(
        "MISSING_PAYLOAD",
        `Payload for boundary '${recorded.name}' could not be resolved from inline content or content store.`,
        {
          boundaryId: recorded.boundary_id,
          contentRef: recorded.output.content_ref,
        }
      );
    }

    const expectedOutputHash = recorded.content_hashes?.output_hash ?? recorded.output.hash;
    if (expectedOutputHash && hashPayload(outputContent) !== expectedOutputHash) {
      throw new BoundaryResolutionError("OUTPUT_MISMATCH", `Captured output evidence is corrupt for boundary '${recorded.name}'.`, {
        boundaryId: recorded.boundary_id,
      });
    }

    return { ...accept(), output: outputContent };
  }

  private matchesIdentity(request: ResolveBoundaryRequest, recorded: ExecutionBoundary): boolean {
    if (request.dependencyIdentity && recorded.dependency_identity &&
      request.dependencyIdentity !== recorded.dependency_identity) return false;
    if (
      request.dependencyIdentity &&
      recorded.dependency_identity &&
      request.dependencyIdentity === recorded.dependency_identity
    ) {
      return true;
    }

    if (request.name === recorded.name) {
      return true;
    }

    // Fallback: sanitized name equality or known alias
    const normReq = request.name.toLowerCase().trim();
    const normRec = recorded.name.toLowerCase().trim();
    if (normReq === normRec) {
      return true;
    }

    // Explicit legacy fallback: prefix or colon-delimited match
    if (normReq.endsWith(`/${normRec}`) || normReq.endsWith(`:${normRec}`)) {
      return true;
    }
    if (normRec.endsWith(`/${normReq}`) || normRec.endsWith(`:${normReq}`)) {
      return true;
    }

    return false;
  }

  getCursor(): number {
    return this.cursor;
  }

  getPartiallyVerifiedCount(): number {
    return this.partiallyVerifiedCount;
  }

  getStartCursor(): number {
    return this.startCursor;
  }

  getSubstitutedCount(): number {
    return this.substitutedCount;
  }

  getForkSubstitutedCount(): number {
    return this.forkSubstitutedCount;
  }

  getHistoricalSubstitutedCount(): number {
    return this.startCursor;
  }

  getTotalBoundaries(): number {
    return this.boundaries.length;
  }

  hasRemaining(): boolean {
    return this.cursor < this.boundaries.length;
  }

  peekNext(): ExecutionBoundary | undefined {
    return this.boundaries[this.cursor];
  }
}
