# Connect Agent

Canonical onboarding lives in `components/projects/ConnectAgentWizard.tsx` and `/dashboard/connect`. Toolbar, command palette, Agents empty state, and project management all open this flow.

## Stages

1. Identify the agent (name, language, method, optional framework).
2. Configure the connection (endpoint, project id, ingest key, install command).
3. Instrument (generated snippet from the real SDK/REST contract).
4. Capture the first execution (bounded poll, 90s).
5. Validate (persisted run + evidence-backed capability profile). Onboarding is not complete until a run is stored for that project.

## Methods

See `lib/studio/connectMethods.ts` and [capabilities](../CAPABILITIES.md#connect-and-capture).

- TypeScript: `npm install @reeprov/client`
- Python: `pip install ./packages/client-python` (PyPI has only the older 0.1.0b1)
- REST: `POST /api/runs/start` with `x-reeprov-key`
- OTLP/HTTP traces, webhook REST, LangGraph and OpenAI Agents Python adapters: implemented in Sprint 16
- CrewAI / Claude Agent SDK / hosted n8n: compatible in principle, unverified

## Credentials

Project ingest keys are issued once, hashed at rest, and never stored in `localStorage` or URLs. They authorize ingestion only. Public demo never issues keys.

Rotate: `POST /api/projects/:projectId/ingest-key`. Revoke: `DELETE` the same path. Dashboard write capability required.

## Examples

`examples/connect/python-agent`, `examples/connect/typescript-agent`, `examples/connect/http-agent`.
