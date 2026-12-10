import { describe, expect, it } from "vitest";
import {
  isActiveCapturePolling,
  isEligibleFirstCapture,
  runFirstRunPollLoop,
  type FirstRunSummary,
} from "../firstRunPolling";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("isActiveCapturePolling", () => {
  const ready = { isOpen: true, step: 4, projectId: "p1", demoMode: false };

  it("runs only on the capture step", () => {
    expect(isActiveCapturePolling(ready)).toBe(true);
    expect(isActiveCapturePolling({ ...ready, step: 5 })).toBe(false);
    expect(isActiveCapturePolling({ ...ready, step: 3 })).toBe(false);
  });

  it("does not poll when the wizard is closed, demo, or missing a project", () => {
    expect(isActiveCapturePolling({ ...ready, isOpen: false })).toBe(false);
    expect(isActiveCapturePolling({ ...ready, demoMode: true })).toBe(false);
    expect(isActiveCapturePolling({ ...ready, projectId: "" })).toBe(false);
  });
});

describe("isEligibleFirstCapture", () => {
  it("rejects historical runs", () => {
    expect(
      isEligibleFirstCapture(
        { run_id: "old", project_id: "p1", started_at: "2020-01-01T00:00:00.000Z" },
        { projectId: "p1", notBeforeMs: Date.parse("2026-01-01T00:00:00.000Z") },
      ),
    ).toBe(false);
  });

  it("rejects another project's run", () => {
    expect(
      isEligibleFirstCapture(
        { run_id: "r", project_id: "other", started_at: "2026-06-01T00:00:00.000Z" },
        { projectId: "p1", notBeforeMs: 0 },
      ),
    ).toBe(false);
  });

  it("accepts a run for this project after polling started", () => {
    expect(
      isEligibleFirstCapture(
        { run_id: "r", project_id: "p1", started_at: "2026-06-01T00:00:01.000Z" },
        { projectId: "p1", notBeforeMs: Date.parse("2026-06-01T00:00:00.000Z") },
      ),
    ).toBe(true);
  });
});

describe("runFirstRunPollLoop", () => {
  it("waits for in-flight listRuns before starting the next poll", async () => {
    const inflight = deferred<FirstRunSummary[]>();
    let calls = 0;
    let overlapping = 0;
    let active = 0;
    const abort = new AbortController();
    const loop = runFirstRunPollLoop({
      projectId: "p1",
      notBeforeMs: 0,
      signal: abort.signal,
      intervalMs: 1,
      overallTimeoutMs: 5_000,
      listRuns: async () => {
        calls += 1;
        active += 1;
        if (active > 1) overlapping += 1;
        const result = await inflight.promise;
        active -= 1;
        return result;
      },
    });
    await expect.poll(() => calls).toBe(1);
    inflight.resolve([{ run_id: "r1", project_id: "p1", started_at: new Date().toISOString() }]);
    await expect(loop).resolves.toEqual({ kind: "captured", runId: "r1" });
    expect(overlapping).toBe(0);
  });

  it("ignores historical runs and times out", async () => {
    const abort = new AbortController();
    let now = 0;
    const outcome = await runFirstRunPollLoop({
      projectId: "p1",
      notBeforeMs: 1_000,
      signal: abort.signal,
      now: () => now,
      intervalMs: 10,
      overallTimeoutMs: 30,
      sleepFn: async () => {
        now += 10;
      },
      listRuns: async () => [
        { run_id: "old", project_id: "p1", started_at: new Date(0).toISOString() },
      ],
    });
    expect(outcome.kind).toBe("timeout");
  });

  it("cancels without applying a stale response", async () => {
    const inflight = deferred<FirstRunSummary[]>();
    const abort = new AbortController();
    const loop = runFirstRunPollLoop({
      projectId: "p1",
      notBeforeMs: 0,
      signal: abort.signal,
      listRuns: async () => inflight.promise,
    });
    abort.abort();
    inflight.resolve([{ run_id: "stale", project_id: "p1", started_at: new Date().toISOString() }]);
    await expect(loop).resolves.toEqual({ kind: "cancelled" });
  });

  it("treats request failures as transient until timeout", async () => {
    let now = 0;
    let failures = 0;
    const abort = new AbortController();
    const outcome = await runFirstRunPollLoop({
      projectId: "p1",
      notBeforeMs: 0,
      signal: abort.signal,
      now: () => now,
      intervalMs: 5,
      overallTimeoutMs: 20,
      sleepFn: async () => {
        now += 5;
      },
      listRuns: async () => {
        failures += 1;
        throw new Error("network");
      },
    });
    expect(outcome.kind).toBe("timeout");
    expect(failures).toBeGreaterThan(0);
  });

  it("captures after a delayed list response", async () => {
    const abort = new AbortController();
    const outcome = await runFirstRunPollLoop({
      projectId: "p1",
      notBeforeMs: 0,
      signal: abort.signal,
      intervalMs: 1,
      listRuns: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return [{ run_id: "late", project_id: "p1", started_at: new Date().toISOString() }];
      },
    });
    expect(outcome).toEqual({ kind: "captured", runId: "late" });
  });
});
