# Sprint 28: universal replay, checkpoints and external execution contracts

**Verdict:** `SPRINT_28_REPLAY_AND_CHECKPOINT_QUALIFIED`

Started from `b0b31d1`, the qualified head of Sprint 27 ([pull request 65](https://github.com/RaulMermans/Reeprov/pull/65), not merged). Evidence, matrices and results: [acceptance](../testing/S28-acceptance.md). Contract: [replay contracts](../replay/host-contract.md).

## Summary

An external JavaScript or TypeScript agent can be recorded, replayed, restored from a checkpoint, forked, compared, evaluated and gated over HTTP and the command line, without a change to Reeprov and without Studio. Three agents with different behaviour do so on files and on PostgreSQL.

They are synthetic agents of this repository. "Universal" means one generic contract, not that every agent was tried.

## Debt closed

| Debt | Before | Now |
| --- | --- | --- |
| D24 | The boundary endpoint lost some snake_case fields. A `destructive` call was stored as `read_only`, a call without input as replayable | One parser for every client. Both spellings mean the same; contradictions and unknown fields are refused |
| D8 | A second replay harness, used by tests only | Removed. Its tests run on the production resolver |
| D19 | Tests rewrote golden fixtures; an audit and the browser tests rewrote other checked-in files | Tests compare and write to temporary places. `npm run fixtures:regenerate` is the only way to change fixtures. A guard and CI fail on a change |

## Defects found and fixed

| Defect | Effect |
| --- | --- |
| The server stored any well-formed replay or fork | A made-up `VERIFIED` replay was accepted (201). It is now compared with the recording |
| A failed call could not be replayed | Agents with retries or fallbacks were not reproducible |
| Streams were not part of the host contract | Streamed answers were not reproducible |
| An agent that caught a divergence could end as matched | The first divergence is now kept |
| A network attempt that the agent hid was not always reported | Now `BLOCKED` |
| A run whose process died after its last call could match | Now `UNSUPPORTED`, also when uploaded |
| A redacted response counted as fully verified | Now partial at best |
| The fork engine had a branch for one fixture's tool name | Removed. A tool override now uses up its recorded call |
| The self-check reported a divergence for boundaries without a step id, and claimed executed steps | It walks the recorded calls, and reports 0 host steps |
| A replay refused before the start was reported as a divergence | Refused, with reasons and no divergence |
| A fork with an impossible change crashed the runner | `FAILED`, with the reason |

## Architecture

One resolver answers calls from a recording: `BoundaryResolver`. The host runner, the self-check, the in-process SDK and forks use it. One function says whether a run can be replayed: `assessReplay`. The API, investigations and headless clients get the same answer. Consumer independence and API first are now [permanent principles](../architecture/architecture-map.md#permanent-principles).

## Python

No Python host replay in V1. The engine exists in TypeScript only, and its network guard does nothing in a Python process. Capture and checkpoint registration stay supported. [Decision](../adr/0010-python-host-replay.md).

## Behaviour changes for clients

- REST clients that send unknown or contradictory boundary fields, or no type, now get a rejection. The published SDKs do not.
- Uploads of replays and forks that contradict the recording are refused.
- The current SDK throws `HostCallError` for failed calls inside capturing dependencies, instead of the original error.

## Deployment

Nothing was merged, published or deployed. `docs/CLOUD_RUN_DEMO.md` tells the owner to connect `main` to Cloud Build. The repository holds no trigger configuration, and no Cloud Build check appears on pull requests 63 and 65. Whether a trigger on `main` is active in the Google Cloud project is **not verified**: look there before merging. *Added in Sprint 29: it is active. The merge to `main` started a Cloud Build check in project `reeprov-517221`, and it succeeded.*

## Limits

- Uploaded results are checked for consistency and are not signed (D2).
- Blocking covers Node's network and process APIs, not the operating system.
- Reading and uploading need the dashboard key (D26, D27).
- A change that reaches neither a call, a checkpoint nor the output stays invisible.

## Proposed Sprint 29

Now [done](S29-evidence-integrity.md), in this order:

1. Signed runner results with a registered key (D2). It is the largest gap that this sprint leaves.
2. A read-only key and a runner key (D26, D27).
3. One transaction per run, crash tests at every write, two servers on one database.
