# ADR 0008 — Persistent investigation workspace

## Status

Accepted (Sprint 17)

## Decision

Investigations are first-class persisted records that **reference** canonical executions, comparisons, evaluations, and regressions. Reeprov does not add an autonomous debugging agent, a second ingest engine, or a generic issue tracker.

## Consequences

- Developers can leave and resume a case after restart.
- Evidence change is detectable via fingerprints; missing references stay missing.
- Sprint 18 consumes this context for integrated experimentation.
