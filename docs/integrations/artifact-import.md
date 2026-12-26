# Offline artifact import

`POST /api/ingest/import` with `Content-Type: application/json` (max 2 MB).

Accepted: OTLP JSON traces (every valid trace group), Reeprov events arrays, LangGraph/OpenAI adapter JSON, canonical `RunArtifact` JSON (same steps, tools, models and outcome; imported under `{run_id}_imported`; boundaries are not taken over, so the copy cannot be replayed).

Also accepted: [Moody Blues proxy evidence bundles](moody-blues-mcp-proxy.md).

Rejected: anything but JSON (400), unknown schemas (400), more than 2 MB (413), a run id that exists (409), another project (403). Nothing in a file is executed.

Imported runs are labeled imported. Public demo visitors cannot upload.
