export type ConnectionLifecycle =
  | "not_configured"
  | "configuration_ready"
  | "awaiting_first_execution"
  | "receiving_evidence"
  | "validating_evidence"
  | "connected"
  | "connected_with_limitations"
  | "connection_failed";

export const FIRST_RUN_POLL_INTERVAL_MS = 2000;
export const FIRST_RUN_POLL_TIMEOUT_MS = 90_000;
export const FIRST_RUN_POLL_MAX_ATTEMPTS = Math.floor(FIRST_RUN_POLL_TIMEOUT_MS / FIRST_RUN_POLL_INTERVAL_MS);
export const FIRST_RUN_REQUEST_TIMEOUT_MS = 8_000;

export interface ConnectionDiagnostic {
  code: string;
  title: string;
  recovery: string;
}

const DIAGNOSTICS: Record<string, ConnectionDiagnostic> = {
  incorrect_endpoint: {
    code: "incorrect_endpoint",
    title: "Studio URL is unreachable",
    recovery: "Set REEPROV_URL to the Studio origin (for local use, http://127.0.0.1:3000) and retry.",
  },
  invalid_credentials: {
    code: "invalid_credentials",
    title: "Ingest key rejected",
    recovery: "Rotate the project ingest key in Studio and replace REEPROV_INGEST_KEY. Do not use the dashboard access key.",
  },
  project_mismatch: {
    code: "project_mismatch",
    title: "Key does not match this project",
    recovery: "Use the ingest key issued for this project id. A key from another project cannot ingest here.",
  },
  invalid_event_schema: {
    code: "invalid_event_schema",
    title: "Event schema was rejected",
    recovery: "Compare the payload with the REST examples. Required fields include run_id and a known event_type.",
  },
  network_timeout: {
    code: "network_timeout",
    title: "Timed out waiting for the first execution",
    recovery: "The agent may still be running. Confirm it posted to /api/runs/start, then retry. Delayed execution is not an auth failure.",
  },
  incomplete_evidence: {
    code: "incomplete_evidence",
    title: "A run arrived with limited evidence",
    recovery: "Observation is available. Add model/tool boundaries if you need structured inspection. Replay is not granted from a start/complete pair alone.",
  },
  duplicate_event: {
    code: "duplicate_event",
    title: "Duplicate event identity was ignored",
    recovery: "Retries with the same event_id or boundary_id are idempotent. This is not data corruption.",
  },
  unsupported_method: {
    code: "unsupported_method",
    title: "This integration method is not implemented",
    recovery: "Use TypeScript SDK, Python SDK, REST, OTLP/HTTP, the LangGraph or OpenAI Agents adapters, webhook REST, or JSON artifact import.",
  },
  otlp_endpoint: {
    code: "otlp_endpoint",
    title: "OTLP endpoint rejected the export",
    recovery: "Set OTEL_EXPORTER_OTLP_TRACES_ENDPOINT to {origin}/v1/traces (or /api/v1/traces). Do not put the ingest key in the URL.",
  },
  unsupported_encoding: {
    code: "unsupported_encoding",
    title: "Unsupported OTLP encoding",
    recovery: "Use OTLP/HTTP JSON (application/json) or protobuf (application/x-protobuf). gRPC is not implemented.",
  },
  partial_trace: {
    code: "partial_trace",
    title: "Partial trace received",
    recovery: "The run is stored as partial until reeprov.execution.complete or x-reeprov-complete is sent. Missing parents are warnings, not invented edges.",
  },
  conflicting_duplicate: {
    code: "conflicting_duplicate",
    title: "Conflicting span identity",
    recovery: "The same span id arrived with different timestamps or names. Reeprov kept the original event and recorded a conflict.",
  },
  demo_readonly: {
    code: "demo_readonly",
    title: "Public demo does not accept live agents",
    recovery: "Install Reeprov locally or privately. This walkthrough never issues credentials or persists visitor runs.",
  },
};

export function diagnosticFor(code: string): ConnectionDiagnostic {
  return DIAGNOSTICS[code] ?? {
    code: "connection_failed",
    title: "Connection did not complete",
    recovery: "Check endpoint, project id, and ingest key, then retry. Closing this wizard stops polling.",
  };
}

export function lifecycleFromEvidence(input: {
  configured: boolean;
  demoMode?: boolean;
  runId?: string | null;
  hasLimitations?: boolean;
  failed?: boolean;
  waiting?: boolean;
}): ConnectionLifecycle {
  if (input.demoMode) return "not_configured";
  if (input.failed) return "connection_failed";
  if (!input.configured) return "not_configured";
  if (input.runId && input.hasLimitations) return "connected_with_limitations";
  if (input.runId) return "connected";
  if (input.waiting) return "awaiting_first_execution";
  return "configuration_ready";
}

export function shouldStopPolling(input: {
  unmounted: boolean;
  succeeded: boolean;
  timedOut: boolean;
}): boolean {
  return input.unmounted || input.succeeded || input.timedOut;
}

export function lifecycleLabel(state: ConnectionLifecycle): string {
  switch (state) {
    case "not_configured":
      return "Not configured";
    case "configuration_ready":
      return "Configuration ready";
    case "awaiting_first_execution":
      return "Awaiting first execution";
    case "receiving_evidence":
      return "Receiving evidence";
    case "validating_evidence":
      return "Validating evidence";
    case "connected":
      return "Connected";
    case "connected_with_limitations":
      return "Connected with limitations";
    default:
      return "Connection failed";
  }
}
