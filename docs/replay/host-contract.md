# Replay contracts

How an external agent becomes replayable, without changing Reeprov and without Studio. Boundary contract 1.0, host contract 1.0. `GET /api/contracts` returns both versions, the field names and every classification below.

Smallest complete example: [`minimal-host-adapter`](../../examples/external-agents/minimal-host-adapter/adapter.mjs). Retries and branches: [`branching-recovery`](../../examples/external-agents/branching-recovery/adapter.mjs). Streams and interruptions: [`streaming-interrupted`](../../examples/external-agents/streaming-interrupted/adapter.mjs).

## Who does what

| | Runs where | Does |
| --- | --- | --- |
| Your agent | Your process | Makes every model and tool call through injected dependencies |
| `@reeprov/client` | Your process | Records each call as a boundary, and registers checkpoints |
| `reeprov host-replay`, `host-fork` | Your machine | Load your adapter and answer its calls from the recording |
| Reeprov server | Its own process | Stores evidence and checks results against it. **Never runs your code** |

## Boundary contract

One record per model or tool call, sent to `POST /api/traces/boundaries` as `{ "boundaries": [ … ] }`. Every field has a camelCase and a snake_case name, and both mean the same. The SDKs, REST and webhooks share this contract. Source: [`boundaryContract.ts`](../../lib/core/capture/boundaryContract.ts).

| Field | Needed | Meaning |
| --- | --- | --- |
| `runId`, `boundaryType`, `name` | Always | The run, the kind of call (`tool_call`, `model_call`, …) and what was called |
| `input` | For replay | Exactly what was sent. Send `null` for a call without arguments |
| `output` or `error` | For replay | What the agent got: a value (`null` for nothing), or `{ message, code }` |
| `boundaryId`, `sequenceIndex` | Recommended | Make a retry safe and fix the order. The SDKs set them |
| `status` | No | `completed`, `failed`, `pending`, `interrupted`, `skipped`. `interrupted` means that an outside effect may or may not have happened |
| `declaredSideEffectClass` | For writes | `read_only`, `external_side_effect`, `destructive`, … |
| `dependencyIdentity`, `nodeId`, `stepId`, `startedAt`, `completedAt`, `durationMs`, `isIdempotent`, `idempotencyKey`, `traceCorrelationId`, `inputSummary`, `outputSummary`, `metadata` | No | Context |

| What you send | Answer |
| --- | --- |
| Both names with one value, or `null` for an unset field | Accepted |
| Both names with different values | `REJECTED`, `CONFLICTING_ALIASES` |
| A field that is not in the contract, such as `arguments` or `result` | `REJECTED`, `UNKNOWN_FIELD`, with the right name. Extra data belongs in `metadata` |
| No type, no name, a wrong value | `REJECTED`, with a code that names the field |
| No `input`, no `output` or `error`, or still `pending` | `ACCEPTED` as `NON_REPLAYABLE`, with a warning. It is an observation, never replay evidence |

HTTP is 200 when everything was accepted, 207 when some was, 422 when nothing was. Records of earlier versions stay readable.

## Host contract

An adapter is an object with this shape (types in `@reeprov/client`):

| Member | Meaning |
| --- | --- |
| `identity` | `adapter_id` and `adapter_version`. A checkpoint is only restored by the adapter identity that registered it. Raise the version when the state or the steps change |
| `contractVersion` | The host contract it was written for. Default `"1.0"` |
| `steps` | Step ids in order |
| `initialState(input)` | JSON-serializable start state |
| `supportsResume({ resume_step_index })` | Whether `run` can start there from state alone |
| `run({ state, fromStepIndex, deps, hooks })` | Runs the steps, reports each with `hooks`, returns `{ state, output }` |

`deps` has `callModel(request)`, `callTool({ name, args, sideEffect })` and `streamModel(request)`. Rules:

- No network, file, clock or random access outside `deps`.
- Declare `sideEffect` on every tool that writes. An undeclared write is recorded as `read_only`.
- A failed call throws `HostCallError` with `message` and `code`, live and in replay. Decide on those two only.
- Set `outcomeUnknown: true` on the error of a write that may have happened. It is recorded as `interrupted`.
- A stream is one boundary: its chunks, and whether it ended, broke or was stopped by the agent.

For live runs, pass `createCapturingDependencies(client, runId, live)`. For forks, the module may also export `createCandidateDependencies()`, which returns sandboxed `callModel` and `streamModel` for calls the recording cannot answer. Without it, such a call fails the fork.

## Checkpoints

| State | Shown as | Evidence |
| --- | --- | --- |
| Observed | An observation | The agent said that it got there. Never restorable |
| Registered, state valid | `STATE_VALID_HOST_UNVERIFIED` | Snapshot, matching hash, cursor within the recorded calls, adapter identity |
| Registered, not usable | `INVALID` or `REGISTERED_NOT_RESTORABLE` | A reason: damaged, missing, or redacted state |
| Restorable | `RESTORABLE` | A compatible host resumed from it: in this process, or by an uploaded fork that passed validation |

## What a replay can say

| Status | Verification | Meaning |
| --- | --- | --- |
| `MATCHED` | `VERIFIED` | Every call, checked state and the output are equal to the recording |
| `MATCHED` | `PARTIALLY_VERIFIED` | Equal as far as it can be checked. Sensitive values were removed. Needs `--allow-partial` |
| `DIVERGED` | `UNVERIFIED` | The first difference is in `divergences[0]`. Later ones may follow from it |
| `BLOCKED` | `UNVERIFIED` | The host tried to use the network or start a process, even if it hid the error |
| `UNSUPPORTED` | `UNVERIFIED` | Evidence is missing, redacted or incomplete, or the adapter does not fit. `limitations` says which |

A divergence says **where** behaviour first differs from the recording. It does not say why. The [frozen corpus](../testing/S28-acceptance.md#divergence-corpus) lists what each change looks like, and what replay cannot see.

A replay never makes a live call. Writes are answered from the recording. In a fork, a write that the recording does not have is not sent: the agent gets a marked, simulated answer. The runner intercepts Node's network and process APIs inside its own process. **That is not isolation by the operating system**: run code you do not trust in a container of your own.

## Without Studio

Everything goes through HTTP with `x-reeprov-key`, and the CLI. `npm run test:replay` runs this path.

| To | Use |
| --- | --- |
| See versions and vocabulary | `GET /api/contracts` |
| See what an adapter supports | `reeprov host-describe --adapter adapter.mjs --json` |
| Find a run | `GET /api/runs?projectId=…` |
| Know if and from where it can be replayed, and the expected calls | `GET /api/runs/{id}/replay-eligibility` |
| Read the evidence | `GET /api/runs/{id}/canonical?content=inline`, `GET /api/runs/{id}/checkpoints` |
| Replay | `reeprov host-replay --run {id} --adapter adapter.mjs [--checkpoint c] --server … --upload` |
| Try a fix | `reeprov host-fork --run {id} --adapter adapter.mjs --checkpoint c --mutations fix.json --server … --upload` |
| Read replays with the first difference | `GET /api/runs/{id}/replays` |
| Compare | `POST /api/runs/compare` |
| Evaluate | `POST /api/evals/runs` |
| Gate | `POST /api/regressions/gate` |
| Read the summary, with who produced what | `GET /api/runs/{id}/reliability` |

Reading, replaying and uploading need a runner credential. A read-only key is enough for `GET`; the recorded evidence needs one issued with `--content`. Comparing, evaluating and gating need the owner's access key. An ingest key is refused on purpose. All permissions: [access control](../architecture/access-control.md#permissions).

## Sign results

Once, on the machine that replays:

```bash
reeprov runner-key create --out runner.pem
```

```bash
reeprov runner-key show --key runner.pem | jq -r .public_key > laptop.pub.pem
```

The private key stays in `runner.pem`, readable by you only. Give the **public** key to the operator, who registers it and issues a runner credential:

```bash
reeprov runner-key register --project my-agent --name laptop --public-key laptop.pub.pem
reeprov credentials issue --project my-agent --role runner --label laptop
```

Then set `REEPROV_RUNNER_CREDENTIAL` and `REEPROV_RUNNER_KEY_FILE`, and use `--upload` as before. To replace a key, register the new one with `--replaces <key id>`. If a key was taken, `reeprov runner-key revoke --reason compromised`, and revoke the credential too.

An own runner asks `POST /api/runs/{id}/result-challenges` for a challenge, signs an [envelope](../../lib/core/attestation/envelope.ts) and sends it as `attestation` next to the result. What is bound, and what a signature does not prove: [trust model](../security/evidence-trust-model.md#signed-results).

## What the server checks on upload

A replay or fork that contradicts the recording is refused with 422 and the reasons: a call that was never recorded or was left out, another order, another adapter, a checkpoint without valid state, state or output hashes that differ from the stored ones, full verification of redacted evidence, a reused response that the parent does not have, an executed write.

This proves that a result is **consistent** with the recording. A signature adds **which registered runner** produced it. Neither proves that a host ran or that the result is true: someone with the recording and a key can sign a consistent invention. Results without a signature are shown as unsigned.

## Python

Python agents record boundaries and register checkpoints with the same contract and the same hashes. There is no Python host replay in V1: [decision](../adr/0010-python-host-replay.md).
