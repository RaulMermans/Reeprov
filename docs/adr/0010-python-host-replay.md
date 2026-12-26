# 0010: No Python host replay in V1

**Status:** accepted, Sprint 28

## Decision

V1 replays JavaScript and TypeScript hosts only. The runner answers `UNSUPPORTED_HOST_LANGUAGE` for a Python adapter. Python capture and checkpoint registration stay supported.

## Why

| Question | Finding |
| --- | --- |
| Can Python produce the evidence? | Yes. It uses the same boundary contract, and its canonical hashes equal those of TypeScript (`tests/s13/sdkParity.test.ts`) |
| Is there a Python side of the host contract? | No. `reeprov-client` has no `HostDependencies`, no capturing dependencies, no adapter type |
| Can the engine be reused? | Not from Python. Resolver, planner, state restoration, mutations, redaction and the network guard exist in TypeScript only |
| Port them? | That is a second replay engine with its own bugs, which this sprint set out to avoid |
| Drive a Python process from the TypeScript runner? | Possible, and the only design worth doing. The engine stays single. It needs a protocol between processes for calls, streams, failures and state, the lifecycle of the child process, and a choice of the Python environment |
| Side-effect safety? | The TypeScript guard intercepts Node APIs. It does nothing in a Python process. Python needs its own guard (`socket`, `subprocess`, native clients) before any claim about blocked calls |

A small host would pass a demonstration and fail the safety claim. No user has asked for it, and no V1 capability depends on it.

## Consequence

`replay-host-python` stays `UNSUPPORTED`. When it is taken up: a child process that speaks the host contract over standard input and output, with the TypeScript resolver answering, and a Python guard qualified on the same divergence corpus.
