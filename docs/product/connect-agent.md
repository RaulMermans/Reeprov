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
- Python: `pip install reeprov-client`
- Both registries have 0.1.0: capture only. Checkpoints, replay and forks need the packages in this repository
- REST: `POST /api/runs/start` with `x-reeprov-key`
- OTLP/HTTP traces, webhook REST, offline import, and Python adapters for LangGraph and OpenAI Agents
- CrewAI, Claude Agent SDK, n8n: no adapter, not tested, not selectable

A method can be selected only when `npm run test:connectivity` covers it. That script pastes the snippet shown here into an empty directory and reads the run back from a production server.

## Credentials

Project ingest keys are issued once, hashed at rest, and never stored in `localStorage` or URLs. They authorize ingestion only. Public demo never issues keys.

Rotate: `POST /api/projects/:projectId/ingest-key`. Revoke: `DELETE` the same path. Dashboard write capability required.

## Examples

`examples/connect/python-agent`, `examples/connect/typescript-agent`, `examples/connect/http-agent`.
