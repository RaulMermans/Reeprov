# Offline artifact import

`POST /api/ingest/import` with `Content-Type: application/json` (max 2 MB).

Accepted: OTLP JSON traces (every valid trace group), Reeprov events arrays, LangGraph/OpenAI adapter JSON, canonical `RunArtifact` JSON (trajectory start/end events preserved; imported under `{run_id}_imported`).

Also accepted: [Moody Blues proxy evidence bundles](moody-blues-mcp-proxy.md).

Rejected: zip/executables, unknown schemas, silent overwrite of an existing run id.

Imported runs are labeled imported. Public demo visitors cannot upload.
