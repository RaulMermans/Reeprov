import { ApiError, invalidRequest } from "@/lib/api/errors";

const DEFAULT_MAX_MB = 32;
const MAX_DEPTH = 100;

/** Bytes that a JSON request may have, unless its route allows less. */
export function maxRequestBytes(env: NodeJS.ProcessEnv = process.env): number {
  const wanted = Number(env["REEPROV_MAX_REQUEST_MB"]);
  return (Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, 400) : DEFAULT_MAX_MB) * 1024 * 1024;
}

const megabytes = (bytes: number) => (bytes >= 1024 * 1024 ? `${Math.floor(bytes / 1024 / 1024)} MB` : `${Math.floor(bytes / 1024)} KB`);

/** Refuses a body that says itself that it is too large, before anything else is done for it. */
export function refuseLargeBody(request: Request, limit: number, tooLarge?: ApiError): void {
  if (Number(request.headers.get("content-length") ?? "0") > limit) {
    throw tooLarge ?? new ApiError(413, "payload_too_large", `The request is larger than ${megabytes(limit)}.`, true);
  }
}

/** Reads a body and stops at the limit, whatever length the sender declared. */
export async function readBytes(request: Request, limit: number, tooLarge?: ApiError): Promise<Uint8Array<ArrayBuffer>> {
  const refused = tooLarge ?? new ApiError(413, "payload_too_large", `The request is larger than ${megabytes(limit)}.`, true);
  refuseLargeBody(request, limit, refused);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) throw refused;
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

export const readText = async (request: Request, limit: number, tooLarge?: ApiError) =>
  new TextDecoder().decode(await readBytes(request, limit, tooLarge));

/**
 * Refuses what later code could not walk through safely: values nested deeper
 * than any record needs, and the property name that changes an object's prototype.
 * Without recursion, so that depth cannot exhaust the stack here either.
 */
export function refuseUnsafeJson(root: unknown): void {
  const open: Array<[value: unknown, depth: number]> = [[root, 0]];
  while (open.length > 0) {
    const [value, depth] = open.pop()!;
    if (typeof value !== "object" || value === null) continue;
    if (depth >= MAX_DEPTH) throw invalidRequest(`The request nests values more than ${MAX_DEPTH} levels deep.`);
    if (!Array.isArray(value) && Object.hasOwn(value, "__proto__")) throw invalidRequest('The request uses the reserved property name "__proto__".');
    for (const item of Object.values(value)) open.push([item, depth + 1]);
  }
}
