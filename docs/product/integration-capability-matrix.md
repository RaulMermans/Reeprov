# Integration capability matrix

Source: `lib/studio/connectMethods.ts` and `lib/studio/capabilityProfile.ts`.

## Connection methods (Sprint 14)

| Method | Status | Notes |
| --- | --- | --- |
| `@reeprov/client` (TypeScript) | Verified | `npm install @reeprov/client` |
| `reeprov-client` (Python) | Supported with prerequisites | Install from `packages/client-python`. Host replay is TypeScript-only. |
| HTTP `/api/runs/start`, `/api/traces/events`, `/api/traces/boundaries`, `/api/runs/complete` | Verified | Same contracts as the SDKs |
| LangGraph / CrewAI / OpenAI Agents / Claude Agent SDK / n8n | Planned | Use generic SDKs today. No first-party adapters. |
| OTLP | Planned | No receiver |
| Webhooks | Planned | Not implemented |
| Offline artifact import | Experimental | Demo/fixture import only |

Public demo never issues ingest keys.

## Capture profile states

Independent flags: observation, boundaries, I/O, state, replay eligibility, checkpoints, restoration, evals, regression. States: verified, available, partial, unsupported, unverified, not configured. Restoration is never implied from observation alone.
