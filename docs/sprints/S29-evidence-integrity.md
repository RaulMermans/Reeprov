# Sprint 29: evidence integrity, attribution, scoped access and persistence

**Verdict:** `SPRINT_29_EVIDENCE_INTEGRITY_QUALIFIED`, within the [limits](#limits) below. Hosted CI passed on `a229d02`

Started from `f81b68e` on `main`, whose CI had passed. Evidence and matrices: [acceptance](../testing/S29-acceptance.md).

## Summary

Reeprov now stores a request whole or not at all, says who produced a replay or fork result, and gives agents, applications and runners their own keys. It does not claim that an agent or a runner tells the truth: [trust model](../security/evidence-trust-model.md).

## Debt

| Debt | Before | Now |
| --- | --- | --- |
| D1 | Two writes for each run, no common transaction | One transaction on PostgreSQL, one journal on files. The two shapes remain as D29, without the risk |
| D2 | A runner's result could come from anyone with the recording | Signed, bound to its recording, or shown as unsigned. **A registered runner can still lie** |
| D3 | File and PostgreSQL stores could drift apart | One set of contract tests for all five. It found six differences |
| D4 | Payloads could stay behind | Deleted in the same transaction. `storage gc` for what earlier releases left |
| D5 | Damage read as "no canonical run" | An error that qualifies for nothing |
| D12 | Several servers untested, local copies stayed | Two servers tested, no local copies |
| D14 | Fifteen child tables written, never read | No longer written. Kept, because removing them destroys data without need (D30) |
| D16 | Two ids could share one file | Separate files |
| D22 | Events became canonical at the end of a run | At once |
| D26, D27 | Readers and runners needed the owner's key | Read-only keys and runner credentials |

Blocking V1: D7, D11 and D21. [Debt list](../TECHNICAL_DEBT.md).

## Defects found and fixed

Each has a regression test in `tests/s29` or a scenario in the campaigns.

| Defect | Effect |
| --- | --- |
| A replay uploaded with a stored id and other content replaced the first | Evidence could be overwritten |
| A repeated or different completion overwrote the first outcome | A failed run could become completed |
| A revoked key could still create a run while its project was deleted | A deleted project came back |
| A late status update recreated a deleted project | Same |
| Errors while deleting were swallowed | "Deleted" with evidence left |
| Local copies of evidence resurfaced after a deletion on another server | Same |
| A killed server left a lock for up to 30 seconds | Writes to that run failed |
| Locking a session was forgotten after a restart and unknown to other servers | A locked browser came back |
| Revoking a baseline and enriching a run were not locked | Concurrent changes were lost |
| An identical call without a sequence was refused as a conflict when more calls had followed | A correct retry looked like an error |
| Retrying a checkpoint after the run had ended was refused | Same |
| Two servers created a project twice for its first event | Duplicate projects |
| On PostgreSQL, a fractional duration failed, project lists were cut before filtering, and diagnostics without a project grew without limit | Different behaviour from files |
| Storing a batch rewrote the run for each event; made worse during this sprint, then found by hosted CI | 1,000 spans blocked the server for nine seconds and idle connections were dropped; now 0.7 seconds in total |
| Reports and workflows were written in several steps | Half a record after a crash |

## Architecture

- One function stores a change: [`withStoreTransaction`](../../lib/storage/storeTransaction.ts). [Why a journal, and why Ed25519](../adr/0011-evidence-integrity.md).
- Login and signature are separate. A credential lets a request in; a signing key says who produced a result.
- Four questions about evidence, four fields, never one flag.

## For external applications

A read-only key and `GET /api/runs/{id}/reliability` are enough for an own interface: [guide](../integrations/external-applications.md). It also lists what embedding or an MCP server would still need. None of that was started.

## Upgrade

Back up, stop all earlier servers, start. Going back means restoring the backup. [Instructions](../operations/migration-and-recovery.md).

## Deployment

Nothing was merged, published or deployed. **The Cloud Build trigger on `main` is active**: the merges of pull requests 65 and 66 each started a build in project `reeprov-517221`. Merging this branch will start another one, and its server would migrate the database it uses.

## Limits

- Captured records are not signed (D31).
- The crash campaign covers killed processes at named points, not power loss.
- Two servers, PostgreSQL 16, no pooler and no managed provider (D33).
- The security review was done by the author, not independently.
- Agents and data are synthetic. No outside party has integrated.

## Proposed next sprint

[Sprint 32](../ROADMAP.md#sprint-32-continuous-reliability-engineering): the gate in a team's CI. It closes D7 and D11, two of the three remaining V1 blockers. Sprints 30 and 31 are optional for V1.
