# Sprint 18 — Integrated Experimentation & Verification

Connects persistent investigations to replay, host fork, comparison, evaluation, verification, and regression without new engines.

## Phase 0

- Resolution `verificationStatus` is derived server-side. Caller labels are ignored.
- Attached comparisons, evaluations, regressions, replays, and boundaries must resolve and match project / baseline / candidate identity.
- Evidence fingerprints v2 hash trajectory and boundary **content**, not length or timestamps.
- PostgreSQL updates use `WHERE version = expected`. File mode uses exclusive lock files (shared filesystem, not a claim of lock-free multi-host durability). Previously stored `verified_improvement` rows are not rewritten; GET reports `requires_revalidation` / `stale` when current evidence no longer supports the claim.

## Experiment domain

`Investigation.workflowExperiments[]` plus `verificationRecords[]`. Modes: recorded offline replay, strict/partial host replay, controlled checkpoint fork, independently captured / imported candidate.

## Safety

Default side-effect policy is non-destructive. Host fork continues to simulate external effects (`BLOCKED_SIMULATED` is not a live action). Public Cloud Run demo remains GET-only.
