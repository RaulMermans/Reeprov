import { invalidRequest } from "@/lib/api/errors";

/** The JSON object in a request body. Anything else is the sender's mistake: a 400, which clients do not retry. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw invalidRequest("The request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}
