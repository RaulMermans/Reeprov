/**
 * An optional field sent as null is absent. The Python SDK published as
 * 0.1.0b1 sends every unset field that way.
 */
export function withoutNulls(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== null));
}
