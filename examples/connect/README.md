# Connect Agent examples

Three independently implemented agents. Each must hit a real Studio ingest path.

| Path | Method | Command |
| --- | --- | --- |
| `python-agent/` | Python SDK (`pip install ./packages/client-python`) | `python examples/connect/python-agent/agent.py` |
| `typescript-agent/` | TypeScript SDK | `node --experimental-strip-types examples/connect/typescript-agent/agent.ts` |
| `http-agent/` | REST only | `node examples/connect/http-agent/ingest.mjs` |

Create a project in a private Studio, copy the ingest key, set `REEPROV_*`, run success then `--fail`, then open the run in Executions.

Public demo cannot receive these agents.
