/** Bounded OTLP / import ingestion. Not a production-scale collector. */
export const INGEST_LIMITS = {
  maxCompressedBytes: 4 * 1024 * 1024,
  maxUncompressedBytes: 8 * 1024 * 1024,
  maxSpansPerRequest: 1000,
  maxAttributesPerSpan: 64,
  maxAttributeChars: 4096,
  maxImportBytes: 2 * 1024 * 1024,
} as const;
