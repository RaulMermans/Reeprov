# Sprint 27: universal agent connectivity, SDK compatibility and trust boundary

**Verdict:** `SPRINT_27_UNIVERSAL_CONNECTIVITY_QUALIFIED`

Started from `ef2ba59` on `main`. Evidence, commands and results: [acceptance](../testing/S27-acceptance.md). Current state: [capabilities](../CAPABILITIES.md), [debt](../TECHNICAL_DEBT.md), [roadmap](../ROADMAP.md).

## Summary

An external agent can connect in eight ways, and each was shown from an empty directory, against a production server, with the packages a user would install. Onboarding offers these eight and nothing else. The script it shows is the script that is tested.

"Universal" means that any agent that can call an SDK, REST or OTLP can connect. It does not mean an adapter for every framework. There are two, for LangGraph and OpenAI Agents, both in Python, both observation only.

## Debt closed

| Debt | Before | Now | Shown by |
| --- | --- | --- | --- |
| D15 | On `next start -H 0.0.0.0`, a remote caller with `Host: 127.0.0.1` could read and create projects | The peer address of the socket decides. It is read from Node's own diagnostics channel and marked with a secret of the process, so no header can state it. Headers can only remove trust | `localTrust.test.ts`; `npm run test:local-trust` on a production server |
| D17 | `DELETE /api/projects/{id}` without a confirmation deleted the project | The caller repeats the project id. Missing, wrong or another project's: 400, nothing deleted. An ingest key cannot delete | `projectDeletion.test.ts` on both stores; browser test with a cancelled dialog |
| D10 | `requireIngestKey()` had tests and no caller | Removed. Its cases now test `requireIngestAuth()`, which the routes call. Neither SDK referred to it | `ingestAuthority.test.ts` |
| D18 | Framework tests passed when the framework was not installed, and one ran `npm install` inside `npm run ci` | Replaced by `scripts/qualify-connectivity.mjs` in hosted CI. A missing package fails | The `connectivity` jobs |

## Defects found and fixed

| Defect | Cause | Test |
| --- | --- | --- |
| Onboarding showed scripts that did not run as shown | They assumed a repository checkout or a newer SDK than the registries have | Connectivity; browser test that pastes the script |
| OTLP and framework telemetry was stored as replayable boundaries and tool calls | The adapter from events labelled everything `REPLAYABLE_RECORDED` | `capture`, connectivity |
| A model call with a start and an end counted twice | Both events were counted | `capture` |
| The error of a failed tool was dropped | `error_message` is not part of the event contract | `capture`, connectivity |
| A tool call that arrived only as an event was dropped when another had its own record | Events were read only when there were no records | `capture` |
| All handoffs but the first were lost | The canonical list was never extended | `capture` |
| A revoked key could come back on file storage | Every run rewrites the project's record, without a lock | `capture`: revocation among 20 arriving runs |
| A failed LangGraph or OpenAI execution was imported as completed | Import knew no failure | `capture`, connectivity |
| Importing a run artifact turned every step into two, with a wrong tool name | Steps were not turned back into the events they came from | `capture`, connectivity |
| Boundaries of the published Python SDK with an unset field were refused | It sends null. Sprint 26 had fixed this for events only | `capture`, connectivity |
| Spans above the limit of 1,000 vanished | They were cut without being counted | `capture`, connectivity |
| Malformed JSON on ingest routes answered 500, which the SDKs retry | No check | `capture` |
| The import limit counted characters, not bytes | `length` of a string | `capture` |
| A project key sent with another project's id was accepted by OTLP and import | The header was ignored | `otlp.ingest`, `otlp.integrity`, connectivity |
| The LangGraph and OpenAI adapters lost node names, parents, agents and handoffs | Written against assumed shapes, not the real callbacks | Connectivity |

## Behaviour changes

- `DELETE /api/projects/{id}` needs `?confirmation=<project id>`.
- OTLP and import answer 403 when the key and the named project disagree.
- `personal_local` refuses requests that come through a proxy for a remote client, or from another site in a browser. Use `self_hosted` behind a proxy.

## Not done, on purpose

No package was published and nothing was deployed. No adapter was added. Python host replay, runner signatures and several servers on one database stay with Sprints 28 and 29. New debts: D22 to D25.

## Proposed Sprint 28

Replay and checkpoint engineering, as in the [roadmap](../ROADMAP.md#sprint-28-replay-and-checkpoint-engineering). This sprint confirmed what limits it:

1. Only runs captured through an SDK or REST boundaries can be replayed. OTLP, LangGraph, OpenAI Agents and imports cannot, and should not be made to look as if they could.
2. Host replay exists for TypeScript and was proven with one agent. Python captures boundaries and checkpoints that nothing can replay yet: decide whether V1 needs it.
3. The boundary endpoint accepts some snake_case fields and ignores others (D24), so a REST client can capture a run that looks complete and is not replayable. Fix the contract first.
4. `replayHarness.ts` still duplicates the replay engine (D8), and two tests rewrite golden fixtures (D19).
