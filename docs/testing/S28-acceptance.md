# Sprint 28 acceptance

What was run and what it showed. "Local" is a Linux container with Node 22, Python 3.13 and PostgreSQL 16.

Hosted CI passed on `ae1b80e`, 15 of 15 checks, in [pull request 66](https://github.com/RaulMermans/Reeprov/pull/66): the default gate with an unchanged checkout, data integrity, golden lifecycle and replay qualification on both stores, connectivity on Linux and macOS, three connected agents, SDKs, browser, CLI package and both container images ([run](https://github.com/RaulMermans/Reeprov/actions/runs/51980766545)). Later commits change documentation only.

## Commands and results

| Check | Command | Local result |
| --- | --- | --- |
| Starting commit | `npm run ci` at `b0b31d1` | Pass: 2,292 tests, 23 skipped |
| Audits, lint, types, build | `npm run ci` | Pass. Lint covers JavaScript only (D28) |
| Whole suite, in three shards, without PostgreSQL | `npx vitest run` | Pass: 2,350 tests, 28 skipped. Fixtures unchanged |
| Data integrity and Sprint 28 tests, both stores | `npx vitest run tests/s26 tests/s27 tests/s28 tests/s19/postgres.test.ts lib/core/fork` with PostgreSQL | Pass: 180 tests |
| Replay qualification, files and PostgreSQL | `npm run test:replay` | Pass, both |
| Golden lifecycle, files and PostgreSQL | `npm run test:golden` | 14 of 14, both |
| Connection methods | `npm run test:connectivity` | 11 methods, 76 checks |
| Three connected agents, local trust, SDK suites | `npm run test:qualify`, `test:local-trust`, `test:sdk` | Pass |
| Browser | `npm run test:browser` | 15 pass, 1 skipped: the hosted demo needs a public URL |

## Three agents

`scripts/qualify-replay.mjs` installs each agent in its own directory with the packed SDK, runs it as its own process against a production server, and does the rest over HTTP and the CLI. No Studio page is opened. Records: [files](s28-replay-files.json), [PostgreSQL](s28-replay-postgres.json).

| | [Incident triage](../../examples/external-agents/incident-triage/README.md) | [Branching and recovery](../../examples/external-agents/branching-recovery/README.md) | [Streaming and interrupted](../../examples/external-agents/streaming-interrupted/README.md) |
| --- | --- | --- | --- |
| Recorded capture | 5 calls, one result above 4 KB | 8 calls, 3 of them failures | 5 calls, 3 streams, one broken |
| Strict replay | Verified, 5 of 5 | Verified, 8 of 8, failures raised again | Verified, 5 of 5, the break at the same chunk |
| Checkpoint restoration | From `after_evidence`, 3 of 7 steps | From `after_stock`, 5 of 7 steps | From `after_draft`, 3 of 5 steps |
| Fork | Pages instead of a ticket | Backorder instead of a reservation | Article with its source |
| Divergence | Found at `create_ticket`, sequence 4 | Found at `reserve_stock`, sequence 4 | Found at the review, sequence 2 |
| Side-effect safety | No write repeated, 1 blocked in the fork | No write repeated, 2 blocked | No write repeated, 1 blocked |
| Independent evaluation | Old run fails, fork passes | Old run fails, fork passes | Old run fails, fork passes |
| Regression gate | Fixed passes, old policy blocked | Same | Same |
| After a server crash | Verified again | Verified again | Verified again |
| Limits | Synthetic data | Synthetic failures | A run whose process died cannot be replayed past that point |

The agents are deterministic scripts. They show that the engine reproduces an agent, not that a live model repeats itself. They were written for this repository: no outside party has integrated yet.

## Cases that must not pass

| Case | Result |
| --- | --- |
| Process killed inside a stream | Replays the calls before it, then `UNSUPPORTED` with `RECORDING_INCOMPLETE`. A fork from the last checkpoint completes the work |
| Write without an answer | Replays without repeating it. The result says that its effect is unknown |
| Redacted input or response | Refused in exact mode. `PARTIALLY_VERIFIED` with `--allow-partial` |
| `STRUCTURE_ONLY` capture | Not eligible, with the reason |
| Another project's key | Cannot register a checkpoint (404) or read a run |
| Changed replay upload: invented call, missing call, other output, other adapter, no state checks | 422 each |

## Boundary compatibility

Fixtures: `tests/fixtures/boundary-contract/v1.json`. Tests: `tests/s28/boundaryContract.test.ts`.

| Format | Before (`b0b31d1`) | Now |
| --- | --- | --- |
| camelCase | Complete | Complete |
| snake_case | Side-effect class, dependency, idempotency and trace id lost. A `destructive` call was stored as `read_only` | Complete, identical to camelCase |
| Mixed | Partly lost | Complete |
| Two names, two values | camelCase won, without a word | Refused |
| Unknown field | Dropped, without a word | Refused, with the right name |
| No input | Stored as replayable | Stored as not replayable, with a warning |
| No type | Stored as `custom` | Refused |
| Failed call | Not replayable | Replayable: the failure is raised again |
| npm 0.1.0-beta.1, PyPI 0.1.0b1 | Accepted | Accepted |

## Host adapters and checkpoints

| | Supported | Partial | Unsupported |
| --- | --- | --- | --- |
| Language | JavaScript, TypeScript | | Python ([decision](../adr/0010-python-host-replay.md)) |
| Calls | Model, tool, streamed model, recorded failures | Redacted calls | Calls outside the injected dependencies |
| Fork changes | State, tool results | New model calls: need a sandboxed candidate | Live writes |
| Isolation | | Node network and process APIs | Operating system |
| Source of the run | SDK, REST and webhook boundaries | | OTLP, framework adapters, imports: observation only |

| Checkpoint | Result, on files and PostgreSQL (`tests/s28/checkpoints.test.ts`) |
| --- | --- |
| Observation | Never restorable |
| Registered, no host yet | Valid state, not advertised as restorable |
| Resumed by a compatible host | Restorable, and only that checkpoint |
| State of 300 KB | Restored |
| Changed state, changed fingerprint, missing snapshot, cursor beyond the recording | Refused, for replay and fork |
| Other adapter version, unsupported resume point | Refused |
| Fork uploaded under another run, or with an invented reused response | Refused |
| Redacted state | Registered as not restorable |

## Divergence corpus

`tests/fixtures/divergence-corpus` holds one frozen recording and 28 cases: 4 controls, 23 changes and 1 known blind spot. The expected results were written before the engine ran on them.

| | First run | Now |
| --- | --- | --- |
| Classified as expected | 21 of 23 | 23 of 23 |
| First difference at the expected call and step | 21 of 23 | 23 of 23 |
| False alarms on unchanged behaviour | 0 of 4 | 0 of 4 |

The two misses were one engine defect: a replay that was refused before the host started was reported as a divergence. The engine was changed, the expectations were not. A second defect was corrected while the cases were being written, so it does not show in the first run: differences inside a stream were reported one call too late. The set is small, synthetic and written by the author of the engine. It guards behaviour; it does not estimate accuracy on real agents.

| What changed | First observable difference | Status | Evidence used | Known ambiguity |
| --- | --- | --- | --- | --- |
| Nothing changed | None | MATCHED | all calls, states and output |  |
| Nothing changed, replayed from a checkpoint | None | MATCHED | calls, states and output after the checkpoint |  |
| Nothing changed, replayed from the last checkpoint | None | MATCHED | calls and output after the checkpoint |  |
| The same tool arguments in another key order | None | MATCHED | canonical input hash |  |
| The model prompt changed | `INPUT_HASH_MISMATCH` | DIVERGED | recorded and actual input hash |  |
| Another model is called | `BOUNDARY_IDENTITY_MISMATCH` | DIVERGED | recorded and actual call name |  |
| A tool argument changed | `INPUT_HASH_MISMATCH` | DIVERGED | recorded and actual input hash |  |
| A tool argument changed and the host catches the refusal | `INPUT_HASH_MISMATCH` | DIVERGED | recorded and actual input hash |  |
| The recording holds another tool result, correctly hashed | `STATE_HASH_MISMATCH` | DIVERGED | state hash at the next checkpoint | The host or the recorded result may have changed: only the state after the step differs. |
| A recorded tool result no longer matches its hash | `OUTPUT_MISMATCH` | DIVERGED | stored content and its hash |  |
| A recorded call in the middle is not made | `BOUNDARY_IDENTITY_MISMATCH` | DIVERGED | next recorded call; the actual call is recorded later | A skipped call and a changed order look the same at the first difference. |
| The last recorded call is not made | `MISSING_BOUNDARY` | DIVERGED | one recorded call left at the end |  |
| A call that was never recorded, in the middle | `BOUNDARY_IDENTITY_MISMATCH` | DIVERGED | next recorded call; the actual call is recorded nowhere | An inserted call and a replaced call look the same at the first difference. |
| A call after everything that was recorded | `EXTRA_BOUNDARY` | DIVERGED | no recorded call left |  |
| Two calls in another order | `BOUNDARY_IDENTITY_MISMATCH` | DIVERGED | next recorded call; the actual call is recorded later | A skipped call and a changed order look the same at the first difference. |
| A write is sent twice | `BOUNDARY_TYPE_MISMATCH` | DIVERGED | next recorded call is a model call | The type and name of the next recorded call decide between a type and an identity mismatch. |
| The host no longer repeats a failed read | `STATE_HASH_MISMATCH` | DIVERGED | state hash at the checkpoint after the step | The state shows it first. The missing call would show at the next call. |
| The host takes another branch | `BOUNDARY_IDENTITY_MISMATCH` | DIVERGED | recorded and actual call name | An inserted call and a replaced call look the same at the first difference. |
| The host computes another state without another call | `STATE_HASH_MISMATCH` | DIVERGED | state hash at the checkpoint after the step |  |
| Only the final output differs | `OUTPUT_MISMATCH` | DIVERGED | hash of the recorded output | The step that changed it is unknown: no checkpoint lies between. |
| State changes after the last checkpoint and reaches neither a call nor the output | None | MATCHED | none | Invisible to replay: nothing recorded depends on it. |
| The host stops reading a stream early | `ORDER_MISMATCH` | DIVERGED | recorded chunks and how the stream ended |  |
| The host asks for one response instead of a stream | `BOUNDARY_TYPE_MISMATCH` | DIVERGED | recorded response is a stream |  |
| The host uses the network outside its dependencies | `NETWORK_ATTEMPT_BLOCKED` | BLOCKED | intercepted Node API call | Only Node APIs are intercepted. This is not operating-system isolation. |
| The host has another adapter version | Refused before the host starts | UNSUPPORTED | adapter identity on the checkpoint |  |
| A recorded result is gone | Refused before the host starts | UNSUPPORTED | availability of every payload, checked before the host starts |  |
| A recorded input was redacted | `INPUT_UNVERIFIABLE` | UNSUPPORTED | redaction status of the input |  |
| The recorded process died before the transfer | `RECORDING_INCOMPLETE` | UNSUPPORTED | run status and the calls up to the interruption | What the agent would have done next is unknown. |

An exact reproduction is possible only for the controls.

## Not verified

- An integration by someone outside the project.
- Live models, untrusted host code, Windows. macOS ran the connectivity checks only.
- A malicious runner. A consistent but invented result would be accepted (D2).
- Two servers on one database, and a crash at every single write (S29).
- The Google Cloud Build trigger, which is configured outside this repository.
