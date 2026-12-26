/**
 * An optional field sent as null is absent. The Python SDK published as
 * 0.1.0b1 sends every unset field that way.
 * `keep` names fields where null is a value, such as what a tool returned.
 */
export function withoutNulls(raw: unknown, keep: string[] = []): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).filter(([name, value]) => value !== null || keep.includes(name)));
}
