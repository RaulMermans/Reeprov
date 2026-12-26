# Sprint 29 acceptance

What was run and what it showed. "Local" is a Linux container with Node 22, Python 3.13 and PostgreSQL 16. All data is synthetic.

Hosted CI: all 15 checks passed on `a229d02`, the last commit that changes code ([run](https://github.com/RaulMermans/Reeprov/actions/runs/52025303020)). It repeated the PostgreSQL tests (279 pass, 5 skipped), both crash campaigns and the two-server scenarios, and ran the storage tests on macOS with a file system that ignores case. Earlier commits failed there: test fixtures were ignored by git, one test depended on the order of files, reports of the same millisecond had no fixed order, and [batches were stored event by event](../sprints/S29-evidence-integrity.md#defects-found-and-fixed).

## Commands and results

| Check | Command | Local result |
| --- | --- | --- |
| Whole suite without PostgreSQL | `npx vitest run` | Pass: 2,410 tests, 87 skipped |
| Sprint 29 tests on files | `npx vitest run tests/s29` | 59 pass |
| Sprint 29 tests on PostgreSQL | Same, with `REEPROV_TEST_DATABASE_URL` | 59 more pass |
| Crash campaign | `npm run test:crash` | 27 cases on files, 23 on PostgreSQL |
| Two servers | `npm run test:two-servers` | 14 scenarios |
| Golden lifecycle, both stores | `npm run test:golden` | 14 of 14, both |
| Replay with three agents, both stores, runner credential and signing key only | `npm run test:replay` | Pass, both |
| Connection methods, with the published SDKs | `npm run test:connectivity` | 11 methods, 76 checks |
| Three connected agents, local trust, SDK suites | `npm run test:qualify`, `test:local-trust`, `test:sdk` | Pass |
| Browser | `npm run test:browser` | 15 pass, 1 skipped: the hosted demo needs a public URL |

The other matrices are where they are used: [evidence authority](../security/evidence-trust-model.md#evidence-authority), [credential permissions](../architecture/access-control.md#permissions), [migration](../operations/migration-and-recovery.md#upgrade-from-sprint-28).

## Signed results

`tests/s29/attribution.test.ts`, each case on both stores, through the real route handlers. "Nothing stored" is checked after every refusal.

| Attack or mistake | Answer |
| --- | --- |
| Changed result; changed envelope; changed signature | 422, nothing stored |
| Unknown key, key of another project, revoked key | 422, nothing stored |
| Signature for another project, run, checkpoint, recording or adapter | 422, nothing stored |
| Unknown envelope version | Refused, nothing stored |
| Recording changed after signing | 422, nothing stored |
| Challenge used twice, or of another run | 422 |
| Missing signature with a runner credential | 422, `SIGNATURE_REQUIRED` |
| Same id, other content | 409, the stored result stays |
| Same result again | 200, duplicate |
| Correctly signed, but contradicts the recording | 422 |
| Correctly signed and consistent, but false | Stored as `SIGNED` and `NOT_CHECKED`. **It does not become verified** |
| Key or credential revoked while the upload runs | Nothing is stored after the revocation was answered |
| Stored result edited later | `SIGNATURE_NO_LONGER_VALID`; an investigation decides `INCOMPATIBLE_EVIDENCE` |

## Scoped keys

`tests/s29/scopedAccess.test.ts`: every key against every route of the inventory, both stores. Refused requests change nothing. Other projects answer 404. Summaries contain no recorded content. `npm run test:replay` runs the whole external journey without the owner's key on the agent's side: capture with an ingest key, replay, fork and upload with a runner credential, summary with a read-only key.

## Crash campaign

`scripts/qualify-crash.mjs` starts a production server, sends one request, and the server kills itself with `SIGKILL` at the named point. A second process then starts on the same store. The state is read over HTTP, `reeprov storage verify` must find nothing damaged, and the client sends the identical request again. Records: [files](s29-crash-files.json), [PostgreSQL](s29-crash-postgres.json).

| Fault point | Storage backend | Acknowledged | Recovered | Data loss | Retry result |
| --- | --- | --- | --- | --- | --- |
| `run.before_create`, start | Files, PostgreSQL | No | Nothing stored | None | HTTP 201 |
| `events.after_validation`, events | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `checkpoint.before_store`, checkpoint | Files, PostgreSQL | No | Nothing stored | None | HTTP 201 |
| `result.before_store`, signed replay result | Files, PostgreSQL | No | Nothing stored | None | HTTP 201 |
| `tx.after_payload`, calls with a large payload | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `tx.after_run_record`, calls with a large payload | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `project.deleting`, project deletion | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `project.deleting:2`, project deletion | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `tx.before_commit`, calls with a large payload | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `tx.before_commit`, completion | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `tx.before_commit`, events | Files, PostgreSQL | No | Nothing stored | None | HTTP 200 |
| `tx.before_commit`, signed replay result | Files, PostgreSQL | No | Nothing stored | None | HTTP 201 |
| `tx.after_commit`, calls with a large payload | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `tx.after_commit`, checkpoint | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `tx.after_commit`, completion | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `tx.after_commit`, events | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `tx.after_commit`, failure | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `tx.after_commit`, project deletion | Files, PostgreSQL | No | Whole change stored | None | HTTP 404 |
| `tx.after_commit`, signed replay result | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `tx.after_commit`, start | Files, PostgreSQL | No | Whole change stored | None | HTTP 200 |
| `journal.applying`, calls with a large payload | Files | No | Whole change stored | None | HTTP 200 |
| `journal.applying`, completion | Files | No | Whole change stored | None | HTTP 200 |
| `journal.applying`, project deletion | Files | No | Whole change stored | None | HTTP 404 |
| `journal.applying, then journal.recovering`, signed replay result | Files | No | Whole change stored | None | HTTP 200 |
| `SIGKILL after 5 acknowledgements`, 6 concurrent writers to one run | Files, PostgreSQL | Yes, all before the kill | Every acknowledged record stored | None | not repeated |
| `SIGKILL after 40 acknowledgements`, 6 concurrent writers to one run | Files, PostgreSQL | Yes, all before the kill | Every acknowledged record stored | None | not repeated |
| `SIGKILL after 120 acknowledgements`, 6 concurrent writers to one run | Files, PostgreSQL | Yes, all before the kill | Every acknowledged record stored | None | not repeated |

"Nothing stored" is correct there: the client got no answer, and its retry succeeds. A retried deletion answers 404 because the project is gone.

**Only these points were tested.** Not tested: power loss, a full disk, a failing database host, a kill inside PostgreSQL itself.

## Interrupted runs

`tests/s29/recovery.test.ts`, both stores.

| Case | Result |
| --- | --- |
| Agent dies without a word | Events and calls are canonical. The run stays `UNFINISHED` |
| Late, repeated and unordered events | Stored once each, in order |
| Batch with invalid records | Valid ones stored, others named, no payload left behind |
| Completion sent again, or a different one | The first outcome stays |
| Explicit failure | Evidence kept |
| Server restarted | Nothing marks the run as completed |

## Corruption and deletion

| Case | Result |
| --- | --- |
| Canonical record damaged | 409 for evidence, replay eligibility, evaluation and upload. Summary says `DAMAGED`. A gate does not pass |
| Payload damaged or missing | Found when it is read, and by `storage verify` |
| Quarantine | The damaged record is kept, the run is no longer replayable |
| Payload used by two runs, one deleted | Kept until the last one goes |
| Payload named only by a damaged or quarantined run | Kept |
| Garbage collection | Deletes only with `--apply` |
| Project deleted while a run in it is damaged | Nothing left |
| Ids that differ in case or punctuation | Separate files. Linux tests cover the names; the macOS job runs the same tests on a file system that ignores case |

## Two servers

`scripts/qualify-two-servers.mjs`: two production servers, separate directories, one PostgreSQL 16 database. [Record](s29-two-servers.json).

| Scenario | Server A | Server B | Durable outcome | Qualification |
| --- | --- | --- | --- | --- |
| Both start on one database | Starts | Starts | Both ready | Pass |
| The same start sent to both | Start | The same start | One run; 1 created, 5 existing | Pass |
| Conflicting records under one id | A call | Another call with its id | The acknowledged one is stored, the other was refused | Pass |
| Completion against failure | Complete | Fail | One outcome, the same on both servers | Pass |
| Duplicate records | Event and call | The same event and call | Each stored once, the other answered as a duplicate | Pass |
| Concurrent ingestion into one run | 30 requests | 30 requests | 60 records, one unbroken sequence, every payload readable from either server | Pass |
| Concurrent checkpoint registration | 10 checkpoints | 10 checkpoints, one shared id | 19 checkpoints; the second state under one id was refused | Pass |
| One challenge for two results | A result | Another result with its challenge | The challenge was used once | Pass |
| Reads on the other server at once | Writes | Reads after each acknowledgement | 10 of 10 acknowledged writes visible | Pass |
| Concurrent replay submissions | A signed result | The same result, and another | Each result once, signed; changed content under a stored id refused | Pass |
| Credential revocation | Revokes | Uses the credential | Refused on the other server with the next request | Pass |
| A locked browser session | Locks | Uses the session | Refused on the other server with the next request | Pass |
| Project deletion during ingestion | Deletes the project | Writes to it | Nothing left or recreated; keys refused at once; the other project untouched | Pass |
| One server is killed while both write | Killed, restarted with an empty directory | Goes on | 68 acknowledged writes, all stored; the survivor was not blocked | Pass |

Not tested: more than two servers, different releases side by side (stop the old ones first), connection poolers, replicas.
