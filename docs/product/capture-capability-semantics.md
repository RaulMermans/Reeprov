# Capture capability semantics

Mapped in `lib/studio/capabilityProfile.ts` from `computeCaptureReadiness`.

| Capability | Available when | Never inferred from |
| --- | --- | --- |
| Observation | Run lifecycle timestamps | Replay |
| State visibility | `run.state` / memory / context | Checkpoints or restore |
| Checkpoint inspection | Checkpoint records | Ordinary state snapshots |
| Restoration / fork | Registered checkpoint **and** resume adapter identity | Snapshot, checkpoint id, or framework name |
| Recorded replay | Planner replayable **and** model/tool/boundary evidence | Start/complete traces alone |
| Verified replay | Host-replay execution evidence (not claimed in this mapping) | Eligible replay |
| Evaluation readiness | Eval assertions on the run | Regression gates |
| Regression qualification | Evals **and** a comparable baseline | A passing eval or a successful run |

Python host-replay remains unsupported unless separately implemented and qualified.

Statuses: `verified`, `available`, `partial`, `unsupported`, `unverified`, `not_configured`, `missing_prerequisites`. No readiness percentages on the OS profile.
