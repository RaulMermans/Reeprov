# Connect Agent examples

Three independently implemented agents. Each must hit a real Studio ingest path.

| Path | Method | Command |
| --- | --- | --- |
| `python-agent/` | Python SDK (`pip install ./packages/client-python`) | `python examples/connect/python-agent/agent.py` |
| `typescript-agent/` | TypeScript SDK | `node --experimental-strip-types examples/connect/typescript-agent/agent.ts` |
| `http-agent/` | REST only | `node examples/connect/http-agent/ingest.mjs` |
| `otlp-agent/` | OTLP/HTTP JSON | `node examples/connect/otlp-agent/export.mjs` |
| `langgraph-agent/` | LangGraph adapter | `python examples/connect/langgraph-agent/run.py` |
| `openai-agents-sdk/` | OpenAI Agents tracing | `python examples/connect/openai-agents-sdk/run.py` |
| `webhook-agent/` | Webhook REST | `node examples/connect/webhook-agent/ingest.mjs` |
| `artifact-import/` | Offline JSON | `POST /api/ingest/import` |

Create a project in a private Studio, copy the ingest key, set `REEPROV_*`, run success then `--fail`, then open the run in Executions.

Public demo cannot receive these agents.
