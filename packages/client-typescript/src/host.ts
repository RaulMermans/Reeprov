/**
 * Replay host contract, version 1.
 *
 * An agent that wants Reeprov offline replay and checkpoint forks is written
 * against injected dependencies: every nondeterministic call (model, tool)
 * goes through `HostDependencies`. Live runs pass dependencies that execute
 * for real and record a boundary; the developer-side Reeprov runner passes
 * dependencies backed by recorded evidence. The agent's own step logic is
 * the same code in both cases — that is what replay re-executes.
 *
 * Rules for a host adapter:
 * - No network, filesystem, clock or randomness outside `deps`.
 * - `run` must be resumable from any step index `supportsResume` accepts,
 *   using only the provided state.
 * - State must be JSON-serializable.
 * - A call fails with a `HostCallError`, live and in replay. Decide on its
 *   `code` and `message`: nothing else of the original error is recorded.
 */

import type { ReeprovClient } from "./client.js";
import type { PermissionClass, ResumeAdapterIdentity } from "./types.js";

/** Changes when a host adapter written for the previous version would no longer run. */
export const HOST_CONTRACT_VERSION = "1.0";

export interface HostModelRequest {
  provider: string;
  model: string;
  prompt?: string;
  messages?: unknown[];
  [key: string]: unknown;
}

export interface HostToolRequest {
  name: string;
  args: unknown;
  /** Declared effect of the tool. Anything other than read_only is never executed during replay or fork. */
  sideEffect?: PermissionClass;
}

export interface HostDependencies {
  callModel(request: HostModelRequest): Promise<unknown>;
  callTool(request: HostToolRequest): Promise<unknown>;
  /** One model call whose response arrives in pieces. Recorded as one boundary. */
  streamModel(request: HostModelRequest): AsyncIterable<unknown>;
}

export interface HostHooks<TState> {
  onStepStart?(stepIndex: number, stepId: string): void | Promise<void>;
  /** Called after each step with the state the next step will see. */
  onStepComplete?(stepIndex: number, stepId: string, state: TState): void | Promise<void>;
}

export interface ResumePosition {
  resume_step_index: number;
  resume_step_id?: string;
}

export interface ReeprovHostAdapter<TInput = unknown, TState extends Record<string, unknown> = Record<string, unknown>, TOutput = unknown> {
  readonly identity: ResumeAdapterIdentity;
  /** The host contract the adapter was written for. Omitted means "1.0". */
  readonly contractVersion?: string;
  /** Ordered host step ids. */
  readonly steps: readonly string[];
  initialState(input: TInput): TState;
  supportsResume(position: ResumePosition): boolean;
  run(params: {
    state: TState;
    fromStepIndex: number;
    deps: HostDependencies;
    hooks?: HostHooks<TState>;
  }): Promise<{ state: TState; output: TOutput }>;
}

/**
 * How a failed call reaches the agent, live and in replay.
 * Set `outcomeUnknown` on an error thrown by a live tool when the effect may
 * or may not have happened, such as a write that timed out.
 */
export class HostCallError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = "HostCallError";
  }
}

/** What a streamed call records as its output. */
export interface StreamRecord {
  reeprov_stream: 1;
  chunks: unknown[];
  /** `ended`: the stream finished. `failed`: it broke. `stopped`: the agent stopped reading. */
  end: "ended" | "failed" | "stopped";
}

export function isStreamRecord(value: unknown): value is StreamRecord {
  return typeof value === "object" && value !== null && (value as StreamRecord).reeprov_stream === 1 && Array.isArray((value as StreamRecord).chunks);
}

/** Boundary identity shared by capture and replay. Do not change without a schema version bump. */
export function modelBoundaryIdentity(request: HostModelRequest): { name: string; dependencyIdentity: string } {
  const name = `${request.provider}/${request.model}`;
  return { name, dependencyIdentity: `model:${name}` };
}

export function toolBoundaryIdentity(request: HostToolRequest): { name: string; dependencyIdentity: string } {
  return { name: request.name, dependencyIdentity: `tool:${request.name}` };
}

export interface LiveDependencies {
  callModel(request: HostModelRequest): Promise<unknown>;
  callTool(request: HostToolRequest): Promise<unknown>;
  /** Needed only by agents that stream. */
  streamModel?(request: HostModelRequest): AsyncIterable<unknown>;
}

interface RecordedError {
  message: string;
  code?: string;
}

function describe(err: unknown): { error: RecordedError; status: "failed" | "interrupted" } {
  const code = (err as { code?: unknown } | null)?.code;
  return {
    error: { message: err instanceof Error ? err.message : String(err), ...(typeof code === "string" ? { code } : {}) },
    status: (err as { outcomeUnknown?: unknown } | null)?.outcomeUnknown === true ? "interrupted" : "failed",
  };
}

/**
 * Live dependencies that execute for real and record each call as a keyed
 * boundary whose input is exactly the request object, so replay can verify
 * it by hash. `currentNode` labels each boundary with the host step (node_id).
 */
export function createCapturingDependencies(
  client: ReeprovClient,
  runId: string,
  live: LiveDependencies,
  options: { currentNode?: () => string | undefined } = {},
): HostDependencies {
  const call = async (
    identity: { boundaryType: "model_call" | "tool_call"; name: string; dependencyIdentity: string },
    input: unknown,
    sideEffect: PermissionClass,
    execute: () => Promise<unknown>,
  ): Promise<unknown> => {
    const nodeId = options.currentNode?.();
    const startedAt = Date.now();
    let output: unknown;
    let failed: ReturnType<typeof describe> | undefined;
    try {
      output = await execute();
    } catch (err) {
      failed = describe(err);
    }
    await client.captureBoundary(runId, {
      ...identity,
      nodeId,
      durationMs: Date.now() - startedAt,
      // JSON has no undefined: null records "no arguments" and "returned nothing".
      input: input ?? null,
      ...(failed ?? { output: output ?? null }),
      declaredSideEffectClass: sideEffect,
    });
    if (failed) throw new HostCallError(failed.error.message, failed.error.code);
    return output;
  };

  return {
    callModel: (request) =>
      call({ boundaryType: "model_call", ...modelBoundaryIdentity(request) }, request, "read_only", () => live.callModel(request)),
    callTool: (request) =>
      call({ boundaryType: "tool_call", ...toolBoundaryIdentity(request) }, request.args, request.sideEffect ?? "read_only", () => live.callTool(request)),
    async *streamModel(request) {
      if (!live.streamModel) throw new Error("This agent streams, but its live dependencies have no streamModel().");
      const nodeId = options.currentNode?.();
      const startedAt = Date.now();
      const chunks: unknown[] = [];
      let end: StreamRecord["end"] = "stopped";
      let failed: ReturnType<typeof describe> | undefined;
      try {
        for await (const chunk of live.streamModel(request)) {
          chunks.push(chunk);
          yield chunk;
        }
        end = "ended";
      } catch (err) {
        end = "failed";
        failed = describe(err);
      } finally {
        // Also runs when the agent stops reading.
        await client.captureBoundary(runId, {
          boundaryType: "model_call",
          ...modelBoundaryIdentity(request),
          nodeId,
          durationMs: Date.now() - startedAt,
          input: request,
          output: { reeprov_stream: 1, chunks, end } satisfies StreamRecord,
          ...(failed ? { error: failed.error, status: "interrupted" as const } : {}),
          declaredSideEffectClass: "read_only",
        });
      }
      if (failed) throw new HostCallError(failed.error.message, failed.error.code);
    },
  };
}
