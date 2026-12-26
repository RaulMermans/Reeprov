# Sprint 26: architecture consolidation and V1 foundation

**Verdict:** `SPRINT_26_PARTIALLY_QUALIFIED`

Started from `49249ce` on `main`. Evidence, commands and results: [acceptance](../testing/S26-acceptance.md). Current state: [architecture map](../architecture/architecture-map.md), [capabilities](../CAPABILITIES.md), [debt](../TECHNICAL_DEBT.md), [roadmap](../ROADMAP.md).

## Summary

The lifecycle from connecting an agent to blocking a regression works, on files and on PostgreSQL, against a production server with an agent in its own process. Getting there exposed defects in the parts that people trust most: gates passed on revoked or altered baselines, PostgreSQL deployments left large payloads on local disks, access checks believed spoofable headers, and deleted projects left their evidence behind. All are fixed and have regression tests.

The verdict is "partially" for three reasons. What "verified" rests on is still reported by the runner on the developer's machine. Replay was proven with one reference agent. And [twelve debts](../TECHNICAL_DEBT.md) still block V1.0 or must be settled before it.

## Architecture findings

- The core is sound: one ingest path for boundaries, one gate engine for API and CLI, and verification that is derived and never accepted from a caller.
- The weak part was persistence. Ten evidence stores each had their own copy of "write PostgreSQL, else file", and swallowed database errors in different ways. They now share `lib/storage/recordCollection.ts`.
- Each run still has two records (D1).
- Four documents stated maturity differently, and the launcher had its own copy of the access-mode rules. Both now have one source.
- Moody Blues evidence was already stored as asserted. The interface did not say so.

## Defects fixed

Each was reproduced on the starting commit first. "Both" means files and PostgreSQL.

| Class | Defect | Cause | Fix | Test |
| --- | --- | --- | --- | --- |
| P0 | A gate passed on a baseline that was revoked, superseded, altered, without its run, or of another project | The engine compared evaluations and never looked at the baseline itself | Preconditions in `RegressionGateEngine` | `gatePreconditions` |
| P0 | A baseline could be created for a missing or foreign run, and superseded twice | No check in the route | Checks in the route and the manager | `gatePreconditions` |
| P0 | `headless_ci` was open to anyone who sent `X-Forwarded-For: 127.0.0.1`, ignored `REEPROV_ACCESS_KEY`, and was open on a public address | Trust in client headers | Bound address and key decide | `accessBoundary` |
| P0 | `personal_local` accepted a rebound DNS name; the launcher accepted `127.example.com` | Prefix and peer checks instead of host checks | Exact loopback names | `accessBoundary`, `cli` |
| P0 | PostgreSQL: a payload above 4 KB stayed on the server's disk while the record said `CAPTURED` | `ap_content_blobs` was created and never used | Stored in the run's transaction | `dataIntegrity` |
| P0 | Deleting a run or project left canonical evidence, replays, comparisons, evaluations, investigations and payloads | Deletion knew only the oldest store | Every evidence store takes part; the project goes last | `dataIntegrity`, golden |
| P0 | An experiment candidate without an adapter, or with an extra mutation, was accepted | The check skipped missing fields | Always checked | `evidenceAuthority` |
| P0 | An evaluation suite could be replaced under the same version, so a stored verdict could change meaning | Upsert | Versions are immutable | `dataIntegrity` |
| P0 | A database outage was reported as "not found", or a save as successful | Broad `catch` with a file fallback | Errors propagate | `dataIntegrity` |
| P0 | Remote PostgreSQL could run without TLS, and `sslmode` was ignored | Substring match on the URL | `sslModeFor` | `dataIntegrity` |
| P0 | An event id reused with other content was called a duplicate | Only the id was compared | Fingerprint; `EVENT_ID_CONFLICT` | `ingestionConvergence` |
| P0 | Import dropped events and still said "completed" | Result of the append was ignored | Counted and reported | `ingestionConvergence` |
| P0 | Runs with ids such as `a.b` and `ab` shared one file | Characters were stripped | `fileKey` | `ingestionConvergence` |
| P1 | Terminal status differed between the run list and the evidence | Written twice, by two rules | One rule | `ingestionConvergence` |
| P1 | PostgreSQL lost agent identity, parent event and order, and refused scores of 100 | Missing columns; `NUMERIC(6,4)` | Additive migration | `ingestionConvergence`, `dataIntegrity` |
| P1 | Host replay from a server failed for any run with a payload above 4 KB | The runner received the reference, not the content | `?content=inline`, and payloads travel with a fork | Golden |
| P1 | The published Python SDK (0.1.0b1) got a 422 for every event | It sends unset fields as null | Null means absent | `ingestionConvergence` |
| P1 | A damaged index hid all older runs | The index was treated as the record | Rebuilt from the run files | `dataIntegrity` |
| P1 | Runs of two projects could be compared | No check | 409 | `evidenceAuthority` |
| P1 | An asserted PASS was shown like a verified one | The panel ignored authority | "(asserted)" | `evidenceAuthority` |
| P1 | `reeprov` failed outside its own directory; `npm run db:migrate` never started | Alias relative to the working directory; plain Node cannot resolve the imports | Package root; `tsx` | `cli`; run by hand |
| P2 | Documentation said that PyPI has no package, that a SQLite file exists, and that files are impossible in production | Drift | Corrected against the registries and the code | |

Also removed: `.github/workflows/publish-archify-fix.yml`, a one-off workflow with write access that pushed to `main`; its trigger branch no longer exists. Two SDK test suites that no workflow ran are now in CI; one TypeScript test had been failing unnoticed.

## Convergence of ingestion paths

| Path | Result |
| --- | --- |
| TypeScript SDK, Python SDK, REST | Same store, identity, order and outcomes. Three-agent run and golden lifecycle |
| OTLP, LangGraph, OpenAI Agents | Through `persistNormalizedBatch`. Observation only, never replay-eligible |
| Artifact import | Same. Reports partial persistence |
| Webhook | Is the REST path |
| Moody Blues | Same store, own idempotency by `bundle_id`. Asserted |
| Demo and fixtures | Same store, marked as demo or fixture |
| Investigation experiments | Read evidence by reference, and store none of their own |
| Host replay and fork uploads | Checked against the parent before they are stored |

No new schema version was needed.

## Not done, on purpose

No package was published, nothing was deployed, and no other repository was changed. The two records per run were not merged, because that changes storage for every deployment and belongs with the crash tests of Sprint 29.

## Next: Sprint 27

Universal agent connectivity qualification, as specified in the [roadmap](../ROADMAP.md#sprint-27-universal-agent-connectivity-qualification).
