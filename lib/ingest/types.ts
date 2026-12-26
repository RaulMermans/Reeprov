import type { TraceEvent } from "@/lib/proof-layer/schemas";

export type IngestionTransport = "otlp_http" | "rest" | "sdk" | "webhook" | "import";

export interface IngestionContext {
  projectId: string;
  projectName?: string;
  imported?: boolean;
  completeHint?: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export interface AdapterCapabilities {
  observation: boolean;
  modelSpans: boolean;
  toolSpans: boolean;
  replayFromTelemetry: false;
  checkpointRestore: false;
}

export interface NormalizationResult {
  adapterId: string;
  adapterVersion: string;
  sourceSchemaVersion: string;
  runId: string;
  workflowId: string;
  summary: string;
  events: TraceEvent[];
  completeness: "partial" | "complete";
  /** Set when the source says that the execution as a whole failed. */
  failed?: boolean;
  imported: boolean;
  warnings: string[];
  unsupportedFields: string[];
  source: {
    traceId?: string;
    spanIds: string[];
  };
  provenance: Record<string, unknown>;
  /** Additional distinct executions from the same batch. Never merge these into `runId`. */
  relatedTraces?: NormalizationResult[];
}

export interface NormalizationBatch {
  traces: NormalizationResult[];
  batchWarnings: string[];
  rejectedGroups: Array<{ traceId: string; reason: string }>;
}

export interface IngestionAdapter {
  id: string;
  version: string;
  validate(payload: unknown, context: IngestionContext): ValidationResult;
  normalize(payload: unknown, context: IngestionContext): NormalizationResult;
  describeCapabilities(): AdapterCapabilities;
}

export interface AdapterRegistryEntry {
  id: string;
  version: string;
  transport: IngestionTransport;
  sourceFormat: string;
  schemaVersions: string[];
  frameworkVersions: string[];
  authentication: "project_ingest_key";
  verification: "verified" | "compatible_unverified" | "experimental" | "planned";
  limitations: string[];
  adapter: IngestionAdapter;
}
