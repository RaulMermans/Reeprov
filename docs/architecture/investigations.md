# Persistent investigations

Sprint 17 adds an investigation domain **over** canonical executions. It does not replace capture, replay, comparison, evaluation, or regression engines.

```
External runtimes → ingest adapters → canonical execution evidence
                                          ↓
                              Persistent investigation records
```

Investigations own case identity, status, hypotheses, evidence **references**, experiment **references**, resolution notes, and activity history.

Canonical runs own what happened. Evaluation/regression engines own scores and gate decisions. Investigation records store identifiers, fingerprints, and operator text — not copied payloads.

## Lifecycle

`open → investigating | experimenting | verifying | resolved | archived`

Transitions are explicit and non-linear. A trace-only case can open and resolve without replay.

## Resolution vs verification

A **manual** resolution is never labeled verified. `verified_improvement` is allowed only when `deriveVerificationRecord` returns `VERIFIED_IMPROVEMENT` via `assessImprovementClaim`. Caller-supplied `verificationStatus` is ignored.

## Persistence

JSON files under `{REEPROV_HOME}/investigations/` (Postgres JSON row when `DATABASE_URL` is set). Optimistic concurrency via `version`. Archive does not delete runs.

## API

- `GET/POST /api/investigations` — dashboard read/write
- `GET/PATCH /api/investigations/[id]` — structured `action` + `expectedVersion`

Ingest keys cannot mutate investigations. Cross-project evidence attach is rejected.
