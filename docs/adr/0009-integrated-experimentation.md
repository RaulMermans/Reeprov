# ADR 0009 — Integrated experimentation inside investigations

## Decision

Experimentation is a durable workflow **on** the investigation record. Replay, fork, compare, eval, and regression stay in `lib/core/*`. Verification decisions are computed by `lib/core/investigation/verification.ts` using `assessImprovementClaim`.

## Consequences

No LLM verifier. No server-side arbitrary host execution. Manual resolution remains distinct from verified improvement.
