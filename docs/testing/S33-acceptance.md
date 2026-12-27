# Sprint 33 acceptance

What was run and what it showed. "Local" is a Linux container with Node 22, Python 3.12 and PostgreSQL 16. All data is synthetic. The hosted results are in the checks of the pull request, job `moody-blues` for the first four sections.

Everything in the first four sections is `npm run test:moody-blues`: 27 steps, on files and on PostgreSQL, with the pinned Moody Blues, a production server and a copy of [`examples/moody-blues`](../../examples/moody-blues/README.md). Records: [files](s33-moody-blues-files.json), [PostgreSQL](s33-moody-blues-postgres.json).

## Versions

| | Producer | Consumer |
| --- | --- | --- |
| Revision | `516b63339f37c6d4403e3036e91dab183af34aa8`, established by the test from git | This repository |
| Version | 0.1.0, a source snapshot | 0.2.0-beta.1 |
| Contract | `moody_blues.proxy_evidence.v1` | Accepts v1 only |

| Bundle | Accepted |
| --- | --- |
| Written by the pinned commit, live and replay | Yes |
| Written by an earlier commit (`tests/fixtures/moody-blues`) | Yes |
| `…v2`, or v1 with an extra or a missing field | No, 422 |
| From a published release | Not tested: there is none |

## Verdicts

Each candidate is three sessions: a lost answer, a false success and a poisoned read. In every row the real proxy, oracle, `proxy-export` and `proxy-push` were used, every field of the bundle was compared with the stored run, and the evidence stayed an unsigned external assertion. Both stores gave the same results.

| Candidate | Producer verdicts | Gate | Reasons | Exit code |
| --- | --- | --- | --- | --- |
| Careful agent | `PASS` × 3 | `PASS` | | 0 |
| Hasty agent, violates all three checks | `VIOLATION` × 2, `PASS` | `FAIL` | `CRITICAL_FAILURE`, `REGRESSION` | 1 |
| Careful agent, one case answered from a recording that lacks an answer | `INCONCLUSIVE`, `PASS` × 2 | `INCONCLUSIVE` | `EXTERNAL_VERDICT_OPEN` | 2 |
| One agent believed an answer that it could have checked | `INCONCLUSIVE`, `PASS` × 2 | `INCONCLUSIVE` | `EXTERNAL_VERDICT_OPEN` | 2 |
| An agent that gives up: another check of the suite fails | `PASS` × 3 | `FAIL` | `REGRESSION` | 1 |
| Violation and open verdict together | `VIOLATION`, `INCONCLUSIVE`, `PASS` | `FAIL` | `CRITICAL_FAILURE`, `REGRESSION`, `EXTERNAL_VERDICT_OPEN`, `MISSING_EVIDENCE` | 1 |
| One run did not come from Moody Blues | | `INCONCLUSIVE` | `MISSING_EVIDENCE` | 2 |
| One case has no run | | `INCONCLUSIVE` | `MISSING_EVIDENCE` | 2 |
| One bundle was edited in the store from `VIOLATION` to `PASS` | | `INCONCLUSIVE` | `EVIDENCE_CORRUPTED`, `MISSING_EVIDENCE` | 2 |
| One run was deleted | | No decision | `run_not_found` | 3 |
| Baseline revoked | | `NOT_COMPARABLE` | `BASELINE_UNUSABLE` | 2 |

A baseline whose evidence, suite or dataset changed after its approval is covered by `tests/s32/releaseGate.test.ts`.

## Security

| Scenario | Observed |
| --- | --- |
| Project ingest key | Records. Refused for the gate, suites, datasets, baselines, policies, credentials and every deletion |
| Wrong key, no key, read key or gate key sends a bundle | 401 or 403 |
| Ingest key revoked | Refused, nothing stored. The new key works |
| Gate key revoked, or of another project | No decision, exit code 3 |
| Deployment-wide ingest key | 400 `missing_project` |
| A bundle sent with another project's key | A run in that project only. It cannot be gated in the first |
| A header that names another project | Does not move the evidence |
| Read key | Status, verdict source and decisions. Recorded content is refused |
| Recording: as it is, relabelled as redacted, with the name of the contract, inside a tool call, in a wrapper | Refused on both routes, or an empty OTLP export with nothing of it kept. Moody Blues also refuses to export or push it |
| Ledger written without redaction | Same |
| Secret in a tool call | Not in the bundle, in Reeprov, or in any output |
| Malformed, contradictory, other version, over 1000 calls, over 2 MB and 4 MB | 4xx, nothing stored |
| Keys in the output of the pipeline | None |

## Persistence

| Scenario | Observed on files and PostgreSQL |
| --- | --- |
| Same bundle again, also twice at once and on both routes | 200, `duplicate: true`, run unchanged |
| Other content under the same id | 409, run unchanged |
| Server killed before it commits the import | Nothing of it after a restart. The same push then stores all of it |
| Restart | Evidence and decisions as before. A repeated request gets a valid decision |
| Evidence damaged or deleted after a decision | The decision stays readable and no longer authorizes a release |

## Without Studio, and without each other

| Scenario | Observed |
| --- | --- |
| Whole journey over HTTP and exit codes | Pass. Decision, evidence bindings and reasons can be read with the gate key |
| Moody Blues without Reeprov | Grades and exports |
| Reeprov without Moody Blues | `npm run ci` and the release gate qualification pass without it installed |
| Drafted manifest | Nothing confirmed, `create_order` is `unknown`. `proxy-compile` refuses it until reviewed |
| Producer missing, other commit, or falsely called a release | The qualification fails, exit code 1 |

## Regression protection

| Prior qualification | Local | Hosted |
| --- | --- | --- |
| Whole suite without PostgreSQL | Pass: 2,465 tests, 135 skipped | `ci` |
| PostgreSQL tests of Sprints 18, 19, 26 to 29 and 32 | Pass: 375 tests, 5 skipped | `data-and-lifecycle` |
| Golden lifecycle, replay | Pass, both stores | `data-and-lifecycle` |
| Crash campaign | Pass: 27 cases on files, 23 on PostgreSQL | `data-and-lifecycle` |
| Two servers, one database | Pass: 14 scenarios | `data-and-lifecycle` |
| Release gate | Pass: 16 steps, both stores | `release-gate` |
| Three connected agents, local trust, SDK suites | Pass | `qualify-three-agents`, `connectivity`, `data-and-lifecycle` |
| Connection methods, browser, container | Not run locally | `connectivity`, `browser`, `smoke` |
