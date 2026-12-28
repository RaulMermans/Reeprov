import { invalidRequest } from "@/lib/api/errors";
import { maxRequestBytes, readText, refuseUnsafeJson } from "@/lib/api/readBody";

/** The JSON object in a request body. Anything else is the sender's mistake: a 400, which clients do not retry. */
export async function readJsonObject(request: Request, limit = maxRequestBytes()): Promise<Record<string, unknown>> {
  return parseJsonObject(await readText(request, limit));
}

function parseJsonObject(text: string): Record<string, unknown> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw invalidRequest("The request body must be a JSON object.");
  }
  refuseUnsafeJson(body);
  return body as Record<string, unknown>;
}

/** The same for handlers that check every field themselves. */
export const readJson = readJsonObject as (request: Request) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The same where the body may be left out. A damaged one is still refused: it must not mean "the default". */
export async function readOptionalJsonObject(request: Request, limit = maxRequestBytes()): Promise<Record<string, unknown>> {
  const text = await readText(request, limit);
  return text.trim() === "" ? {} : parseJsonObject(text);
}

interface FieldTypes { string?: string[]; number?: string[]; boolean?: string[]; object?: string[]; strings?: string[] }

/**
 * The same with the types of the fields checked, for handlers that pass them on.
 * A field that is null counts as left out. Which fields are required stays with the handler.
 */
export async function readFields(request: Request, types: FieldTypes) {
  const body = await readJson(request);
  for (const [type, names] of Object.entries(types) as [keyof FieldTypes, string[]][]) {
    for (const name of names) {
      const value = body[name];
      if (value === null) delete body[name];
      if (value === undefined || value === null) continue;
      const list = Array.isArray(value);
      const fits = type === "strings" ? list && value.every((item) => typeof item === "string") : typeof value === type && !list;
      if (!fits) throw invalidRequest(`"${name}" must be ${{ string: "a string", number: "a number", boolean: "true or false", object: "an object", strings: "a list of strings" }[type]}.`);
    }
  }
  return body;
}

/** The first thing that a schema does not accept, as a 400. */
export function parseField<T>(name: string, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw invalidRequest(`"${[name, ...issue!.path.map(String)].join(".")}": ${issue!.message}`);
}
