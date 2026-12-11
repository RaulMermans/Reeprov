# Integrated experimentation (Sprint 18)

Persistent investigations own the engineering context. Experiments coordinate **existing** replay, host-runner, comparison, evaluation, and regression engines. They are not a second execution or evaluation platform.

```
Investigation → experiment specification → existing engines → canonical evidence
  → comparison → evaluation → server-derived verification → optional regression → resolution
```

Verification status is never taken from the client. `assessImprovementClaim` remains the improvement gate. A comparison id plus an evaluation id is not proof.

Host replay and host fork run on a compatible developer machine (`reeprov host-replay` / `reeprov host-fork`). Studio does not execute arbitrary host code. Public demo experimentation is read-only (gateway GET only).

See `docs/sprints/S18-experimentation-verification.md` and `docs/testing/S18-acceptance.md`.
