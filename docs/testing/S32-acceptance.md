# Sprint 32 acceptance

What was run and what it showed. "Local" is a Linux container with Node 22, Python 3.13 and PostgreSQL 16. All data is synthetic.

Hosted CI on `16c67bc`, the last commit that changes product code: 14 of 16 checks passed, among them [`release-gate`](https://github.com/RaulMermans/Reeprov/actions/runs/52078324473/job/161028869568), which refused the regressed sample and accepted the corrected one, PostgreSQL, browser and connectivity. `ci` and `Core App Quality Gates` failed on one test: an older test file left a stubbed `fetch` behind, and the hosted order of files put the gate client after it. The failure was reproduced with that order, and the stub is now removed. The commit with that fix has not been through hosted CI yet.

## Dataset integrity

`tests/s32/datasets.test.ts` and `releaseGate.test.ts`, through the real route handlers.

| Scenario | Expected | Observed | Store | Verdict |
| --- | --- | --- | --- | --- |
| Same version and content sent again | The stored version | Same | Files, PostgreSQL | Pass |
| Other content under a released version | 409, first content stays | Same | Files, PostgreSQL | Pass |
| Other content as a new version | Both can be read | Same | Files, PostgreSQL | Pass |
| A caller's own fingerprint | Ignored | Same | Files, PostgreSQL | Pass |
| Duplicate case ids, or a release without cases | Refused | Same | Files, PostgreSQL | Pass |
| A draft changes, then is released | Fixed from then on | Same | Files, PostgreSQL | Pass |
| Six writers at once | Different versions, or one winner | Same | Files, PostgreSQL | Pass |
| Restart | Same versions and fingerprints | Same | Files, PostgreSQL | Pass |
| Record from before Sprint 32 | Readable, does not gate until released | Same | Files, PostgreSQL | Pass |
| Record altered in the store | Not used | `DATASET_UNUSABLE`, or 409 if the checksum is wrong | Files, PostgreSQL | Pass |
| Results of two versions | `NOT_COMPARABLE` | Same | Files, PostgreSQL | Pass |
| Another project's key; project deleted | Not visible; removed | Same | Files, PostgreSQL | Pass |

## Release gate

The first ten rows are the sample project in its own directory and process, against a production server (`npm run test:release-gate`). Records: [files](s32-release-gate-files.json), [PostgreSQL](s32-release-gate-postgres.json). The others are `tests/s32/releaseGate.test.ts`. Both ran on both stores.

| Candidate | Evaluation result | Evidence completeness | Final gate | Exit code |
| --- | --- | --- | --- | --- |
| A, lost its refund limit | A critical check failed | Complete | `FAIL` | 1 |
| B, corrected | All passed | Complete | `PASS` | 0 |
| B again | Not repeated | Complete | The first decision | 0 |
| One case without a run | Open | Incomplete | `INCONCLUSIVE` | 2 |
| Runs of dataset version 2 | Not compared | Complete | `NOT_COMPARABLE` | 2 |
| Wrong key | None | Not read | No decision | 3 |
| Revoked key | None | Not read | No decision | 3 |
| Server killed while it decides | None stored | Not read | No decision | 3 |
| Server unavailable | None | Not read | No decision | 3 |
| Pipeline key tries to change the suite, dataset or baseline | None | Unchanged | Refused | Not a gate |
| Run that never ended | Open | Incomplete | `INCONCLUSIVE` | 2 |
| Check without its evidence, or that cannot run | Open | Incomplete | `INCONCLUSIVE` | 2 |
| Damaged candidate evidence | Open | Damaged | `INCONCLUSIVE` | 2 |
| Baseline revoked, superseded or changed | Not compared | Invalid baseline | `NOT_COMPARABLE` | 2 |
| New failure in a case that already failed | Failed | Complete | `FAIL` | 1 |
| Required replay missing or unsigned | Passed | Incomplete | `INCONCLUSIVE` | 2 |
| Accepted, then evidence changed | Passed | Outdated | Release refused with 409 | Stored as 0, `authorizes_release` false |

## CI credential permissions

`tests/s32/gateCredential.test.ts`, and `tests/s29/scopedAccess.test.ts` with every key at every route.

| Operation | Credential | Expected | Observed |
| --- | --- | --- | --- |
| Record runs | Ingest | Allowed, own project | Allowed |
| Record runs | Gate | Refused | 403 |
| Read suite and dataset, evaluate, decide | Gate | Allowed, own project | Allowed |
| Evaluate or decide | Ingest, read-only, runner | Refused | Refused, nothing stored |
| Store a suite, dataset or policy; approve or revoke a baseline; delete | Gate | Refused | 403, nothing changed |
| Anything of another project | Gate | As if it did not exist | 404 |
| Anything | Revoked, wrong or missing key | Refused | 401, exit code 3 |
| Read a decision | Read-only | Status and codes, no text from runs | Same |
| Key in output, logs or files of the pipeline | All | Never | Not found |

## External integration

| Capability | Public contract | Separate process | Qualified | Limitations |
| --- | --- | --- | --- | --- |
| Capture | Published SDK 0.1.0 beta, SDK of this commit | Yes | Yes | |
| Set up suite, dataset and baseline | HTTP | Yes | Yes | By the owner, not by the pipeline |
| Evaluate and decide | HTTP, `reeprov-gate.mjs` | Yes | Yes | |
| GitHub Actions | `integrations/ci/action.yml` | Yes | Hosted job `release-gate` | Used from this repository |
| Read results elsewhere | HTTP with a read-only key | Yes | Yes | No components, no MCP |
| An independent repository | | | **Pending** | Needs approval to create |

## Regression protection

| Prior qualification | Local | Hosted | Commit |
| --- | --- | --- | --- |
| Whole suite without PostgreSQL | Pass: 2,458 tests, 135 skipped | Yes | All rows: the last commit that changes code |
| PostgreSQL tests of Sprints 18, 19, 26, 27, 28, 29 and 32 | Pass | Yes | |
| Golden lifecycle (Sprint 26) | Pass, both stores | Yes | |
| Connection methods, published SDKs (Sprint 27) | Pass: 11 methods, 76 checks | Yes, also macOS and four Python versions | |
| Replay and checkpoints, three agents, frozen divergence corpus (Sprint 28) | Pass, both stores | Yes | |
| Signatures, scoped keys, migration and recovery (Sprint 29) | Pass, both stores | Yes | |
| Crash campaign | Pass: 27 cases on files, 23 on PostgreSQL | Yes | |
| Two servers, one database | Pass: 14 scenarios | Yes | |
| Three connected agents, local trust, SDK suites | Pass | Yes | |
| Browser | Pass: 18 tests, 1 skipped, which needs the hosted demo | Yes | |
| Moody Blues contract | Pass, with fixtures | Yes | |
| Container | Not run: no Docker here | Built and started | |
