import type { AdapterCapabilities, IngestionAdapter, IngestionContext, NormalizationResult, ValidationResult } from "../types";
import { decodeOtlpJson } from "../otlp/json";
import { mapSpansToNormalization, OTLP_ADAPTER_VERSION } from "../otlp/mapSpans";
import { INGEST_LIMITS } from "../limits";

export const otlpAdapter: IngestionAdapter = {
  id: "otlp",
  version: OTLP_ADAPTER_VERSION,
  validate(payload: unknown): ValidationResult {
    try {
      const batch = decodeOtlpJson(payload);
      if (batch.spans.length === 0) return { ok: false, errors: ["no_spans"] };
      if (batch.spans.length > INGEST_LIMITS.maxSpansPerRequest) {
        return { ok: true, errors: [`span_batch_truncated:${batch.spans.length}`] };
      }
      return { ok: true, errors: [] };
    } catch (error) {
      return { ok: false, errors: [error instanceof Error ? error.message : "invalid_otlp"] };
    }
  },
  normalize(payload: unknown, context: IngestionContext): NormalizationResult {
    const batch = decodeOtlpJson(payload);
    return mapSpansToNormalization(batch.spans, context);
  },
  describeCapabilities(): AdapterCapabilities {
    return {
      observation: true,
      modelSpans: true,
      toolSpans: true,
      replayFromTelemetry: false,
      checkpointRestore: false,
    };
  },
};
