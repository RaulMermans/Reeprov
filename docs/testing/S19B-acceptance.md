# Sprint 19B — real integration qualification

| Path | Result |
|---|---|
| Python / TypeScript / REST | Unchanged S15.1 three-agent qualification (still required in CI) |
| Official Node OTLP/HTTP JSON exporter | `tests/s19/otlp.official-exporter.test.ts` + `examples/connect/otel-node` |
| Official Python OTLP exporter | Example `examples/connect/otel-python`; skipped unless `opentelemetry` is installed |
| LangGraph | Adapter + example remain; **experimental** until langgraph is installed and HTTP-qualified |
| OpenAI Agents SDK | Processor contract + example remain; **experimental** until Runner is HTTP-qualified |
| Artifact import | Existing S16 tests + `tests/s19/import.isolation.test.ts` |
| Webhook REST | Existing S16 tests + run-start check |
| n8n | Unverified template |
| IRIS | Assessed; current IRIS tree has no Reeprov sink. Fixtures only. Isolated patch not applied |

Replay is not claimed for OTLP, LangGraph checkpoints, or IRIS fixtures.

```bash
npx vitest run tests/s19 tests/s16/otlp.ingest.test.ts tests/s16/import.test.ts tests/s16/webhook.ingest.test.ts
```
