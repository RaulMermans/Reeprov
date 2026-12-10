import {
  FIRST_RUN_POLL_INTERVAL_MS,
  FIRST_RUN_POLL_TIMEOUT_MS,
  shouldStopPolling,
} from "./connectionLifecycle";

export const FIRST_RUN_REQUEST_TIMEOUT_MS = 8_000;

export interface FirstRunSummary {
  run_id: string;
  project_id?: string;
  started_at?: string;
  createdAt?: string;
}

export type FirstRunPollOutcome =
  | { kind: "captured"; runId: string }
  | { kind: "timeout" }
  | { kind: "cancelled" };

/** Poll only while capture is active. Validation must not restart this loop. */
export function isActiveCapturePolling(input: {
  isOpen: boolean;
  step: number;
  projectId: string;
  demoMode: boolean;
}): boolean {
  return Boolean(input.isOpen && input.step === 4 && input.projectId && !input.demoMode);
}

/**
 * First-run correlation: the run must belong to this project and start at or
 * after polling began. Historical executions never complete a new capture.
 */
export function isEligibleFirstCapture(
  run: FirstRunSummary,
  input: { projectId: string; notBeforeMs: number },
): boolean {
  if (!run.run_id) return false;
  if (run.project_id && run.project_id !== input.projectId) return false;
  const raw = run.started_at ?? run.createdAt;
  if (!raw) return false;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return false;
  return ts >= input.notBeforeMs;
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && (error.name === "AbortError" || error.message === "Aborted");
}

export async function runFirstRunPollLoop(input: {
  projectId: string;
  notBeforeMs: number;
  signal: AbortSignal;
  listRuns: (args: { projectId: string; signal: AbortSignal }) => Promise<FirstRunSummary[]>;
  now?: () => number;
  intervalMs?: number;
  overallTimeoutMs?: number;
  sleepFn?: typeof sleep;
}): Promise<FirstRunPollOutcome> {
  const now = input.now ?? Date.now;
  const intervalMs = input.intervalMs ?? FIRST_RUN_POLL_INTERVAL_MS;
  const overallTimeoutMs = input.overallTimeoutMs ?? FIRST_RUN_POLL_TIMEOUT_MS;
  const sleepFn = input.sleepFn ?? sleep;
  const startedAt = now();
  let succeeded = false;

  while (true) {
    const timedOut = now() - startedAt >= overallTimeoutMs;
    if (shouldStopPolling({ unmounted: input.signal.aborted, succeeded, timedOut })) {
      if (input.signal.aborted) return { kind: "cancelled" };
      if (succeeded) break;
      return { kind: "timeout" };
    }

    try {
      const runs = await input.listRuns({ projectId: input.projectId, signal: input.signal });
      if (input.signal.aborted) return { kind: "cancelled" };
      const match = runs.find((run) =>
        isEligibleFirstCapture(run, { projectId: input.projectId, notBeforeMs: input.notBeforeMs }),
      );
      if (match) {
        succeeded = true;
        return { kind: "captured", runId: match.run_id };
      }
    } catch (error) {
      if (input.signal.aborted || isAbortError(error)) return { kind: "cancelled" };
      // Transient failures continue until the overall deadline.
    }

    try {
      await sleepFn(intervalMs, input.signal);
    } catch (error) {
      if (input.signal.aborted || isAbortError(error)) return { kind: "cancelled" };
      throw error;
    }
  }

  return { kind: "cancelled" };
}

export async function listProjectRuns(input: {
  projectId: string;
  signal: AbortSignal;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FirstRunSummary[]> {
  const timeoutMs = input.requestTimeoutMs ?? FIRST_RUN_REQUEST_TIMEOUT_MS;
  const requestAbort = new AbortController();
  const onParentAbort = () => requestAbort.abort();
  input.signal.addEventListener("abort", onParentAbort);
  const timer = setTimeout(() => requestAbort.abort(), timeoutMs);
  try {
    const fetchImpl = input.fetchImpl ?? fetch;
    const res = await fetchImpl(
      `/api/runs?projectId=${encodeURIComponent(input.projectId)}&limit=5`,
      { signal: requestAbort.signal },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { runs?: FirstRunSummary[] };
    return data.runs ?? [];
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener("abort", onParentAbort);
  }
}
