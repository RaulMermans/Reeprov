# IRIS external integration — Sprint 19 assessment

Inspected `/home/raul-mermans/Desktop/IRIS` without modifying it.

## Finding

The current IRIS tree has `TodayTraceSink` (in-memory / process-local observability). It does **not** contain a Reeprov client, ingest key wiring, or a REST sink to Reeprov.

Sprint 10.2 dogfood in this repository (`docs/dogfood/iris.md`, `tests/dogfood/irisDogfood.test.ts`) uses **canonical fixtures** (`iris-run-*-001`) and a documented copy-in TypeScript client. That is evidence of a prior REST-shaped integration, not a live IRIS process in Sprint 19.

## Safe qualification that was exercised

- Fixture ingest auth isolation (`project-iris`).
- Canonical baseline / failure / candidate comparison and eval suite load in `tests/dogfood/irisDogfood.test.ts`.

Replay from those fixtures remains **partial** (recorded substitution). Do not claim IRIS host replay.

## Isolated patch (not applied)

If IRIS owners authorize instrumentation, add a `TodayTraceSink` implementation that POSTs the existing Reeprov REST contract (`/api/runs/start`, events, boundaries, complete) using a project-scoped ingest key. Do not import Reeprov internals into IRIS.

## Other candidates

AAO and Open VS Code were not instrumented. IRIS remains the preferred candidate once a sink exists in the IRIS repo.
