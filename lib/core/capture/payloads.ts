/**
 * A stored run names payloads above the inline limit by hash. These functions
 * put the content back for a reader on another machine, and take it out again
 * before the run is stored.
 */

import { ApiError } from "@/lib/api/errors";
import type { RunArtifact } from "../contracts/runArtifact";
import { getContentStore } from "./contentStore";
import { canonicalJsonStringify, computeSha256 } from "./hashing";

interface Payload {
  content?: unknown;
  content_ref?: string;
}

/** Copies the artifact, passing every payload that has a reference through `change`. */
function mapPayloads(artifact: RunArtifact, change: (payload: Payload, text: boolean) => Payload): RunArtifact {
  const apply = <T extends Payload>(payload: T, text: boolean): T =>
    (payload.content_ref ? { ...payload, ...change(payload, text) } : payload);
  return {
    ...artifact,
    boundaries: artifact.boundaries.map((b) => ({
      ...b, input: apply(b.input, false), ...(b.output ? { output: apply(b.output, false) } : {}),
    })),
    context: artifact.context.map((c) => ({ ...c, items: c.items.map((item) => apply(item, true)) })),
  };
}

/** Adds the content of every referenced payload that the store still has. */
export async function inlinePayloads(artifact: RunArtifact): Promise<RunArtifact> {
  const refs = new Set<string>();
  mapPayloads(artifact, (p) => (refs.add(p.content_ref!), {}));
  const store = getContentStore();
  const found = new Map<string, string | null>();
  for (const ref of refs) found.set(ref, await store.get(ref));
  return mapPayloads(artifact, (p, text) => {
    const raw = found.get(p.content_ref!);
    if (p.content !== undefined || raw == null) return {};
    return { content: text ? raw : JSON.parse(raw) };
  });
}

/** Separates inline content from its reference, and refuses content that the reference does not name. */
export function splitPayloads(artifact: RunArtifact): { artifact: RunArtifact; blobs: Array<{ content: string; mimeType: string }> } {
  const blobs: Array<{ content: string; mimeType: string }> = [];
  const split = mapPayloads(artifact, (p, text) => {
    if (p.content === undefined) return {};
    const content = text ? String(p.content) : canonicalJsonStringify(p.content);
    if (`blob:${computeSha256(content)}` !== p.content_ref) {
      throw new ApiError(422, "content_ref_mismatch", `The content sent for ${p.content_ref} is not the content it names.`, true);
    }
    blobs.push({ content, mimeType: text ? "text/plain" : "application/json" });
    return { content: undefined };
  });
  return { artifact: split, blobs };
}
