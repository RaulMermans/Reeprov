# Integration capability matrix

Source: `lib/studio/connectMethods.ts` and `lib/studio/capabilityProfile.ts`.

## Connection methods

| Method | Availability | Notes |
| --- | --- | --- |
| `@reeprov/client` (TypeScript) | Verified generic SDK | `npm install @reeprov/client` |
| `reeprov-client` (Python) | Verified generic SDK, prerequisites | `pip install ./packages/client-python`. Host replay is TypeScript-only. |
| HTTP `/api/runs/start`, `/api/traces/events`, `/api/traces/boundaries`, `/api/runs/complete` | Verified manual REST | Same contracts as the SDKs |
| LangGraph | Experimental | Local HTTP StateGraph capture (`tests/s19/framework.http.test.ts`). Default GitHub CI does not install langgraph. Not Studio. Checkpoints not restorable |
| OpenAI Agents SDK | Experimental | Local Runner + ScriptedModel (`tests/s19/framework.http.test.ts`). Default GitHub CI does not install openai-agents |
| CrewAI / Claude Agent SDK / hosted n8n | Compatible in principle, unverified | Use generic SDKs, REST, webhook, or OTLP |
| OTLP | Official Node OTLP/HTTP JSON exporter exercised | Python official exporter is an example. gRPC/metrics/logs unsupported |
| Webhooks | Verified manual REST | Same ingest contract; an n8n template is not an executed workflow |
| Offline artifact import | Experimental | JSON OTLP / Reeprov / adapter exports. No anonymous public uploads |

Public demo never issues ingest keys.

## Framework matrix

| Runtime | Status |
| --- | --- |
| Custom Python | Verified generic SDK |
| Custom TypeScript | Verified generic SDK |
| HTTP-capable runtime | Verified manual REST |
| LangGraph, OpenAI Agents SDK (Python) | Experimental native adapter; local HTTP when packages installed |
| CrewAI, Claude Agent SDK, n8n | Compatible, unverified |
| OTLP exporters | Node official OTLP/HTTP JSON qualified; Python example; no gRPC |

Native adapter means first-party instrumentation in this repository. Manual SDK use is not a native adapter.

## Capture profile states

Independent flags: observation, structured inspection, model-call, tool-call, I/O, state, recorded replay, checkpoint inspection, restoration, fork, evals, regression.

States: verified, available, partial, missing prerequisites, unsupported, unverified, not configured.

Observation is not replayability. A checkpoint id is not restoration. An eval result is not a regression improvement.
