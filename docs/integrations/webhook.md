# Webhook / low-code HTTP

There is no second ingest API. Low-code systems POST the existing REST contract:

1. `POST /api/runs/start`
2. `POST /api/traces/events` and/or `/api/traces/boundaries`
3. `POST /api/runs/complete` or `/api/runs/fail`

Authenticate with `x-reeprov-key`. Retry with the same `event_id` is idempotent. Conflicting payloads with the same id are not overwritten.

`examples/connect/webhook-agent/n8n-workflow.json` is an **unverified** hosted-n8n template. The HTTP contract is verified by `examples/connect/webhook-agent/ingest.mjs`.
