/** Who produced a stored runner result, as the server established it. */

import { z } from "zod";
import { signedEnvelopeSchema } from "./envelope";

export const submitterSchema = z.object({
  role: z.enum(["OWNER", "RUNNER"]),
  credential_id: z.string().optional(),
});

/**
 * Set by the server only; a value in an upload is discarded. A result without
 * it was stored before results could be signed and counts as unsigned.
 */
export const resultAttributionSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("UNSIGNED"),
    submitted_by: submitterSchema,
    received_at: z.string(),
  }),
  z.object({
    status: z.literal("SIGNED"),
    signed: signedEnvelopeSchema,
    /** Name under which the owner registered the key. */
    runner_name: z.string(),
    /** Kept with the result, so that it can be checked again without the registry. */
    public_key: z.string(),
    verified_at: z.string(),
    /** Redaction can change a result after its signature was checked; its digest then no longer matches. */
    stored_content: z.enum(["AS_SIGNED", "CHANGED_BY_REDACTION"]),
    submitted_by: submitterSchema,
  }),
]);
export type ResultAttribution = z.infer<typeof resultAttributionSchema>;
