# Moody Blues evidence contract

What Reeprov accepts from Moody Blues, and what it guarantees about it. For how to use it, see the [guide](moody-blues-mcp-proxy.md).

## Versions

| | `moody_blues.proxy_evidence.v1` |
| --- | --- |
| Identity | `schema_version`, exact. It is the only version. Any other `moody_blues.…` is refused (422) |
| Tested with | Moody Blues `516b633`, version 0.1.0, a **source snapshot**. No release exists |
| Written by | `moody-blues proxy-export` |
| Older output | The bundles in `tests/fixtures/moody-blues`, from an earlier commit, are still accepted |
| Transport | `POST /api/v1/traces` (what `proxy-push` uses, at most 4 MB) or `POST /api/ingest/import` (at most 2 MB), JSON |
| Authentication | The project's ingest key, as `Authorization: Bearer` or `x-reeprov-key`. The project comes from the key |
| Limits | 1000 calls in a bundle |
| Verdicts | `PASS`, `VIOLATION`, `INCONCLUSIVE` |
| Authority | External assertion, unsigned |

**Policy.** v1 stays as it is. Unknown fields are refused, so a new field needs a new version, also an optional one. Reeprov will add a version next to v1, and say here when one is dropped. A new commit of Moody Blues counts as supported when `producer.json` names it and `npm run test:moody-blues` passes with it.

## Fields

Every field is required, and unknown ones are refused. "Nullable" means that the key is there with `null`.

| Field | Meaning |
| --- | --- |
| `bundle_id` | `mbpe_` and 16 hex digits. New with every export |
| `contains_unredacted_payloads` | Always `false` |
| `created_at_utc`, `target_label` | When, and of which server |
| `execution_mode` | `live`, or `replay` if a recording answered |
| `fault_plan_summary` | Nullable. Plan, rules, declared risks |
| `ledger` | `session_id`, target settings with the fault plan (nullable), observed tools, and the calls in order |
| `ledger.calls[]` | Arguments, result, status, injected fault, what upstream really did, and how a replayed answer was found |
| `verdict` | The checks and their status, findings with `call_ids`, delivered faults, how the claim was read, and `replay_fidelity` (nullable) |

## What is checked

A bundle is refused if:

- it is, or holds anywhere, a recording, or anything marked as unredacted, or its ledger was written with redaction off;
- its verdict does not follow from its checks: any `violated` is `VIOLATION`; at least one `held` and nothing `undetermined` is `PASS`; everything else is `INCONCLUSIVE`;
- a finding reports a violation of a check that is not `violated`;
- the verdict is about another session, another number of calls, or calls that are not in the ledger;
- `execution_mode` does not fit the ledger;
- a call contradicts itself: a fault without its kind, an `ok` call with an error, an upstream status that does not fit, a replay match for a call that never reached the recording.

Moody Blues enforces the same rules when it writes, so these are signs of an edited or damaged bundle. **A consistent bundle can still be made up.** Reeprov does not grade the calls again, and nothing in the bundle proves who wrote it.

## Answers

| Answer | When |
|---|---|
| 201 | Stored |
| 200, `duplicate: true` | This `bundle_id` was already stored. Nothing was added |
| 400 `missing_project` | The key belongs to no project |
| 401, 403 | No key, a wrong or revoked one, or one that may not record |
| 409 `bundle_id_conflict` | This `bundle_id` was stored with other content. The stored run is unchanged |
| 413 | Too large, or too many calls |
| 422 `raw_payload_refused` | See above |
| 422 `invalid_proxy_evidence` | See above. The message names the field, never its value |
| 503 `persistence_failed` | Nothing was stored. Push the same bundle again |

An import is one transaction. After any failure, also a crash of the server, there is either the whole run or nothing, and pushing the same file again is always safe. `proxy-push` tries once and exits with 0 for any 2xx, 1 for another answer or none, and 2 if it refused to send.

Every export gets a new `bundle_id`. Exporting one session again, for instance with another `--claim`, therefore gives a second run. Its `lineage.root_run_id` and the `linked_run_id` in the answer name the first run of that session. It has no `parent_run_id`, because nothing was forked.

## What is stored

- One run per bundle, `mbp_<project>_<hex>`, with `provenance.metadata.source` = `moody-blues-mcp-proxy`, the execution mode, target, bundle, session and fault plan.
- One `tool_call_completed` or `tool_call_failed` event per call, in ledger order, with every field of the call in its `metadata`. The canary token of an injection is not kept as such, only its tool name. Reeprov redacts again, so a value that Moody Blues had already redacted in part may be blanked whole.
- The full verdict in `evidence.verification_events`, with `origin: "externally_observed"` and `authority: "asserted"`, a review with the checks and findings, and eval results for the issues view.

## Not supported

Recordings (cassettes), unredacted ledgers, signed bundles, other Moody Blues reports than the proxy's, and pulling evidence from Moody Blues.
