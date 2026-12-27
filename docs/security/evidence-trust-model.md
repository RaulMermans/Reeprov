# Evidence trust model

What Reeprov knows about a piece of evidence, and what it does not. Code: [`evidenceTrust.ts`](../../lib/core/trust/evidenceTrust.ts). API: `GET /api/runs/{id}/reliability`.

**A signature proves that the holder of a registered key signed exactly this result. It does not prove that the result is true.**

## Four questions, four answers

They are never combined into one "verified" flag, and one answer never raises another.

| Question | Field | Answers |
| --- | --- | --- |
| Whose statement is it? | `source` | `AGENT_REPORTED`, `RECORDED_OBSERVATION`, `RUNNER_REPORTED`, `EXTERNAL_ASSERTION`, `SERVER_DERIVED` |
| Does it fit the recording? | `consistency` | `CONSISTENT_WITH_RECORDING`, `NOT_APPLICABLE` |
| Who produced it? | `attribution.status` | `SIGNED`, `UNSIGNED`, `SIGNATURE_NO_LONGER_VALID`, `NOT_APPLICABLE` |
| Did anyone but the producer check the outcome? | `outcome_check` | `SERVER_EVALUATED`, `EXTERNALLY_ASSERTED`, `NOT_CHECKED` |

Whether the stored record is intact is a fifth, separate answer: `evidence.state` is `FINISHED`, `UNFINISHED` or `DAMAGED`.

## Five words that are not the same

| Word | Says | Does not say |
| --- | --- | --- |
| **Recorded** | The SDK, or another source with the project's key, sent this. It is stored unchanged | That it happened so |
| **Replayed** | The agent's code ran again on a developer's machine, with the recorded answers instead of real calls, and did or did not do the same | That it would do the same with a real model |
| **Signed** | The holder of a registered key sent exactly this result | That the result is true |
| **Independently evaluated** | The Reeprov server graded the recorded output with a fixed suite. The producer had no part in it | That the recording is true, or that the suite asks the right questions |
| **Externally asserted** | Another tool or person says so. Reeprov keeps it under their name | Anything that Reeprov checked |

A release needs evaluated evidence. None of the others can replace it: [release gate](../evaluation/release-gate.md).

## Evidence authority

| Evidence | Source | Integrity checked | Signed | Attribution | Independent verification |
| --- | --- | --- | --- | --- | --- |
| Events, evals sent by the agent | Agent's claim | Hash of the stored record | No | The project's ingest key let it in. Not kept per record | None |
| Recorded calls (boundaries) | Observation by the SDK in the agent's process | Record hash, payload hashes | No | Same | None. Code in the same process could record something else |
| Checkpoint | Same | State hash compared with the client's | No | Same | A host that resumed from it, for `RESTORABLE` only |
| Replay or fork result | The runner's report | Compared with the recording on upload; signature checked again when shown | Yes with a runner credential, optional for the owner | Registered runner key, or "unsigned" | None by itself |
| Self-check of a recording | Server | Same | Not applicable | Server | It checks the recording, not the agent |
| Evaluation run | Server, over stored evidence | Record hash | Not applicable | Server | Yes for the graded output, as recorded |
| Investigation decision | Server, from the rows above | Fingerprint of each reference | Not applicable | Names the signer of each replay and fork, or "unsigned" | As strong as its weakest reference |
| Regression gate | Server | A damaged run or baseline cannot pass | Not applicable | Server | Same |
| Moody Blues verdict | External assertion, also after a gate has graded the run with it | Bundle is consistent with itself | No | The key that sent it. A bundle does not name the producer's revision | None. It stays asserted |
| Imported artifact | Whoever exported it | Schema | No | The key that sent it | None |

Tests: `tests/s29/attribution.test.ts`, `tests/s29/recovery.test.ts`, `tests/s18/qualification.test.ts`, `scripts/qualify-replay.mjs`, `scripts/qualify-moody-blues.mjs` and `lib/integrations/moody-blues/__tests__`.

## Signed results

Ed25519, from Node's `crypto`. The signed bytes are `reeprov.runner-result.v1\n` followed by the envelope as canonical JSON. The envelope binds:

| Bound | So that a signature cannot be |
| --- | --- |
| `project_id`, `run_id`, `experiment_id` | Moved to another project, run or experiment |
| `baseline_fingerprint` | Used for a recording that changed since |
| `checkpoint_id`, `adapter`, `host_contract_version` | Used for another starting point or adapter |
| `result_type`, `result_id`, `result_digest` | Put on other content |
| `challenge` | Sent a second time for another result. One use, 15 minutes, one run |
| `key_id`, `envelope_version`, `issued_at` | Attributed to another key or read by other rules |

| Upload | Answer |
| --- | --- |
| Signed and correct | 201, `SIGNED` |
| The same result again | 200, `DUPLICATE` |
| A stored id with other content | 409 |
| Changed content or envelope, unknown, foreign or revoked key, wrong binding, used or expired challenge | 422 with a code. Nothing is stored |
| No signature, runner credential | 422, `SIGNATURE_REQUIRED` |
| No signature, owner | 201, `UNSIGNED` |
| Signed, but contradicts the recording | 422 |

**Results from before Sprint 29** have no attribution. They are shown as unsigned and are never signed afterwards.

**Rotation and revocation.** A revoked key signs nothing new. Results that it signed earlier stay attributed, and show when and why the key was revoked. After `compromised`, decide yourself which of them to repeat: the server cannot tell when the key was taken.

**Redaction** can change a result after its signature was checked. That is recorded as `CHANGED_BY_REDACTION`; the digest then no longer matches the stored content, and the server's note is the only record that it once did.

## What this does not cover

- A runner that lies. It has the recording and a key, so it can sign a consistent invention. Only an independent run would find out.
- A stolen signing key together with a stolen runner credential, until both are revoked.
- Someone who can write to the database or the store directory. Hashes find accidents and careless edits. That person can also replace the hash and the registered key.
- What agents send at capture. Those records are not signed.
- The machine of the runner. There is no hardware attestation.
