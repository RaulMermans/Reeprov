# Universal ingestion

See ADR `docs/adr/0007-universal-ingestion.md`.

Adapters live under `lib/ingest/`. Persistence is `persistNormalizedResult` → existing `RunStore` + `mutateCanonicalRun`. No parallel OTEL/LangGraph database.
