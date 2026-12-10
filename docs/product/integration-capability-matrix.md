# Integration capability matrix

Source: `lib/studio/connectMethods.ts` and `lib/studio/capabilityProfile.ts`.

## Connection methods

| Method | Availability | Notes |
| --- | --- | --- |
| `@reeprov/client` (TypeScript) | Verified generic SDK | `npm install @reeprov/client` |
| `reeprov-client` (Python) | Verified generic SDK, prerequisites | `pip install ./packages/client-python`. Host replay is TypeScript-only. |
| HTTP `/api/runs/start`, `/api/traces/events`, `/api/traces/boundaries`, `/api/runs/complete` | Verified manual REST | Same contracts as the SDKs |
| LangGraph | Verified native adapter (Python) | Checkpoint metadata is not restoration |
| OpenAI Agents SDK | Verified native adapter (Python tracing processor) | TypeScript SDK unverified |
| CrewAI / Claude Agent SDK / hosted n8n | Compatible in principle, unverified | Use generic SDKs, REST, webhook, or OTLP |
| OTLP | Verified generic OpenTelemetry integration | OTLP/HTTP JSON and protobuf traces only |
| Webhooks | Verified manual REST | Same ingest contract; n8n template unverified |
| Offline artifact import | Experimental | JSON OTLP / Reeprov / adapter exports. No anonymous public uploads |

Public demo never issues ingest keys.

## Framework matrix

| Runtime | Status |
| --- | --- |
| Custom Python | Verified generic SDK |
| Custom TypeScript | Verified generic SDK |
| HTTP-capable runtime | Verified manual REST |
| LangGraph, OpenAI Agents SDK (Python) | Verified native adapter |
| CrewAI, Claude Agent SDK, n8n | Compatible, unverified |
| OTLP exporters | Verified OTLP/HTTP traces |

Native adapter means first-party instrumentation in this repository. Manual SDK use is not a native adapter.

## Capture profile states

Independent flags: observation, structured inspection, model-call, tool-call, I/O, state, recorded replay, checkpoint inspection, restoration, fork, evals, regression.

States: verified, available, partial, missing prerequisites, unsupported, unverified, not configured.

Observation is not replayability. A checkpoint id is not restoration. An eval result is not a regression improvement.
