# Sprint 19 initial release inventory

> Historical. Current classes are in [CAPABILITIES.md](../CAPABILITIES.md).

Canonical starting SHA: `d6b481f5279e25adcf9d229373513f098c8d5042` (`origin/main`, PR #53).
Branch / worktree: `sprint/19-public-beta` at `~/Desktop/Reeprov-sprint-19`.

Classification is from tests and acceptance docs, not source presence alone.

| Capability | Class | Notes |
|---|---|---|
| TypeScript SDK capture | Implemented and qualified | S13 + three-agent HTTP |
| Python SDK capture | Implemented and qualified | Source/wheel, not PyPI |
| REST ingestion | Implemented and qualified | Three-agent HTTP agent |
| Project-scoped credentials | Implemented and qualified | Lifecycle tests |
| Connect Agent wizard | Implemented and qualified | Browser tests; demo mode educational |
| Strict host replay / fork (TS incident-triage) | Implemented and qualified | S13 + S18 qualification |
| Compare / eval / regression gates | Implemented and qualified | S13 proofs |
| OS shell | Implemented and qualified | S14 |
| Investigations | Implemented but partially qualified | S17; public demo fixture only |
| Experiment verification | Implemented but partially qualified | S18; correlation optional until 19A |
| File-backed store | Implemented and qualified | Default tests |
| PostgreSQL stores | Implemented and locally qualified | `tests/s19/postgres.test.ts` against Docker Postgres `127.0.0.1:55432`; not GitHub CI |
| OTLP/HTTP receiver | Experimental | JSON/protobuf; observation not replay |
| Official OTEL SDK export | Implemented but partially qualified | Node official exporter in CI tests; Python official exporter local HTTP |
| Artifact import | Experimental | Unit tests |
| Webhook REST path | Implemented but partially qualified | Unit tests; n8n template unverified |
| LangGraph adapter | Experimental | Local HTTP StateGraph capture when langgraph is installed |
| OpenAI Agents SDK | Experimental | Local Runner + ScriptedModel when openai-agents is installed |
| OTLP/gRPC, metrics, logs | Unsupported | Documented |
| Python host replay | Unsupported | Documented |
| Public hosted demo | Implemented but partially qualified | Seed comparison fixed; Cloud Run not rebuilt this pass |
| Scanner / ZIP audit | Implemented but partially qualified | Secondary surface |
| LLM auditors | Unsupported | Flag off |
| `pulse` branding | Obsolete | Compat shims |

Research (`research/h3-final-paper`), stash `pre-sprint-14 preserve…`, `/tmp/reeprov-sprint14-preserve`, and existing worktrees were not modified.
