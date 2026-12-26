# Connect Agent examples

Each directory is a small agent that sends its run to Reeprov. Hosted CI runs them from a clean install (`npm run test:connectivity`).

| Path | Method | Command |
| --- | --- | --- |
| `python-agent/` | Python SDK | `python agent.py` |
| `typescript-agent/` | TypeScript SDK | `node --experimental-strip-types agent.ts` |
| `http-agent/` | REST | `node ingest.mjs` |
| `otel-node/` | Official OpenTelemetry exporter for Node | `npm ci && node export.mjs` |
| `otel-python/` | Official OpenTelemetry exporter for Python | `python export.py` |
| `langgraph-agent/` | LangGraph adapter, Python 3.11 or newer | `python run.py` |
| `openai-agents-sdk/` | OpenAI Agents adapter, Python | `python run.py` |
| `webhook-agent/` | REST, as a webhook sender would use it | `node ingest.mjs` |
| `artifact-import/` | Offline JSON | `POST /api/ingest/import` |

`otlp-agent/` builds OTLP JSON by hand and is not part of that check. `webhook-agent/n8n-workflow.json` was never run in n8n.

Create a project in Studio, copy its ingest key, and set:

```bash
export REEPROV_URL=http://127.0.0.1:3000
export REEPROV_PROJECT_ID=...
export REEPROV_INGEST_KEY=ree_live_...
```

Python examples list their packages in `requirements.txt`; the SDK examples need `pip install reeprov-client` or `npm install @reeprov/client`. Most take `--fail` to record a failure. The public demo cannot receive these agents.
