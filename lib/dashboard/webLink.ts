/** The address if it is an ordinary web link. Recorded data must not put another scheme, such as `javascript:`, behind a click. */
export function webLink(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  try {
    return ["https:", "http:"].includes(new URL(value).protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}
