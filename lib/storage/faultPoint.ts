/**
 * Named places where a test can kill the process.
 *
 * `REEPROV_FAULT_POINT=<name>` or `<name>:<n>` sends SIGKILL to this process the
 * n-th time it reaches that place, so that crash tests stop a real server
 * between two chosen writes. Unset, which is every normal start, it does nothing.
 */

const POINT = Symbol.for("reeprov.faultPoint");
const state = globalThis as { [POINT]?: Map<string, number> };

export const FAULT_POINTS = [
  "run.before_create",
  "events.after_validation",
  "tx.after_payload",
  "tx.after_run_record",
  "tx.before_commit",
  "tx.after_commit",
  "journal.applying",
  "checkpoint.before_store",
  "result.before_store",
  "project.deleting",
  "journal.recovering",
  "migration.between",
  "import.after_runs",
] as const;

export type FaultPoint = (typeof FAULT_POINTS)[number];

export function faultPoint(name: FaultPoint): void {
  const wanted = process.env["REEPROV_FAULT_POINT"];
  if (!wanted) return;
  const [point, nth = "1"] = wanted.split(":");
  if (point !== name) return;
  const seen = (state[POINT] ??= new Map());
  const count = (seen.get(name) ?? 0) + 1;
  seen.set(name, count);
  if (count === Number(nth)) process.kill(process.pid, "SIGKILL");
}
