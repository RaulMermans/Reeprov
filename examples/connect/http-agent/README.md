# Connect example — HTTP / REST

Captures an execution without either native SDK.

```bash
export REEPROV_URL=http://127.0.0.1:3000
export REEPROV_PROJECT_ID=connect-http-agent
export REEPROV_INGEST_KEY=ree_live_...

node examples/connect/http-agent/ingest.mjs
node examples/connect/http-agent/ingest.mjs --fail
```

Uses `POST /api/runs/start`, `/api/traces/events`, `/api/traces/boundaries`, `/api/runs/complete` (or `/fail`) with `x-reeprov-key`.
