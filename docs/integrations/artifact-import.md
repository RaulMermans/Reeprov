# Offline artifact import

`POST /api/ingest/import` with `Content-Type: application/json` (max 2 MB).

Accepted: OTLP JSON traces, Reeprov events arrays, LangGraph/OpenAI adapter JSON, canonical `RunArtifact` JSON.

Rejected: zip/executables, unknown schemas, silent overwrite of an existing run id.

Imported runs are labeled imported. Public demo visitors cannot upload.
