# Sprint 16 — Universal Ingestion & Framework Interoperability

**Branch:** `sprint/16-universal-ingestion`  
**Canonical start:** `097003f082c75bee48b46ed41fdecd9fe65d1a36` (`origin/main`, PR #50)  
**Worktree:** `/home/raul-mermans/Desktop/Reeprov-sprint-16`  
**Research stash:** `stash@{0}` `pre-sprint-14 preserve…` **not modified**. `/tmp/reeprov-sprint14-preserve` present. Other worktrees left intact.

## Positioning

Reeprov remains engineering infrastructure, not a mandatory agent runtime. Adapters normalize into the existing canonical store. Telemetry is not replay.

## What shipped

- Versioned `lib/ingest` adapter registry
- OTLP/HTTP JSON + protobuf traces at `/v1/traces` (rewrite) and `/api/v1/traces`
- LangGraph Python callback adapter + example StateGraph
- OpenAI Agents `TracingProcessor` adapter (SDK 0.27.0 interface)
- JSON artifact import `POST /api/ingest/import`
- Webhook-compatible REST (same ingest API) + unverified n8n template
- Connect Agent methods, provenance inspector, honesty guards for replay/restore

## Verification commands

```bash
npx vitest run tests/s16
npx tsc --noEmit
npx vitest run tests/s15/connectIngest.route.test.ts
npx vitest run scripts/cloud-demo-gateway.test.mjs
```

LangGraph `StateGraph.invoke` was executed in an isolated venv (`langgraph` 0.2+). openai-agents 0.27.0 `TracingProcessor` methods confirmed. Default `npm test` does not pip-install those packages.

## Public gateway

POST `/v1/traces`, `/api/v1/traces`, `/api/ingest/import` remain 405/404 on the demo gateway.

## Known gaps

- OTLP/gRPC, metrics, logs: deferred
- Hosted n8n: template unverified
- CrewAI / Claude Agent SDK: compatible, unverified
- Browser Playwright and full `npm run ci` not re-run as the sprint objective (legacy CI debt authorized)
- Checkpoint restoration: Sprint 18
