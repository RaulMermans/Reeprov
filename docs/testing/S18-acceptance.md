# Sprint 18 acceptance

## Commands

```bash
npx vitest run tests/s18 tests/s17 tests/s16/otlp.ingest.test.ts tests/s16/import.test.ts
npx vitest run tests/s13/externalReplayFork.test.ts tests/s18/qualification.test.ts
npx tsc --noEmit
```

Inherited CI debt is recorded separately. Do not treat pending GitHub workflows as passed.

## Qualification IDs

Recorded by `tests/s18/qualification.test.ts` against the incident-triage example (actual host replay/fork, not fixture scores).
