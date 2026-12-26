# Webhook / low-code HTTP

There is no second ingest API. Low-code systems POST the existing REST contract:

1. `POST /api/runs/start`
2. `POST /api/traces/events` and/or `/api/traces/boundaries` ([fields](../replay/host-contract.md#boundary-contract))
3. `POST /api/runs/complete` or `/api/runs/fail`

Authenticate with `x-reeprov-key`. Retry with the same `event_id` is idempotent. Conflicting payloads with the same id are not overwritten.

`examples/connect/webhook-agent/n8n-workflow.json` is a template that was **never run in n8n**. The HTTP contract is what CI verifies, including ten simultaneous deliveries of the same event.
