# Sprint 34 acceptance

What was run and what it showed. "Local" is a Linux container with Node.js 22, Python 3.12 and PostgreSQL 16. All data is synthetic. "Hosted" is the job `distribution` in the checks of the pull request, unless another job is named.

## Distribution

| Artifact | Built | Installed in an empty directory | Used against an installed server | Published |
| --- | --- | --- | --- | --- |
| `reeprov` (server, Studio, command), npm | Yes, 2.8 MB, 453 MB with dependencies | Yes | Yes, files and PostgreSQL | **No** |
| `@reeprov/client` 0.2.0-beta.1, npm | Yes, same bytes twice | Yes | Yes | **No**. 0.1.0-beta.1 is |
| `reeprov-client` 0.2.0b1, wheel and sdist | Yes, same bytes twice | Yes, both | Yes | **No**. 0.1.0b1 is |
| Sample project | Yes, same bytes twice | Yes | Yes | **No** |
| Container image | Hosted, both Dockerfiles, and `docker compose` of the guide | | Hosted | **No** |

`npm run test:distribution`, 10 steps: [files](s34-distribution-files.json), [PostgreSQL](s34-distribution-postgres.json). It checks the hashes of the manifest, that no private file is packed, that both SDKs store a record **once** although the first answer to every kind of request is lost, a replay signed by the installed command, and that a deleted project comes back.

The published 0.1.0 SDKs are still tested against this server (job `connectivity`). Without boundary ids they can store a boundary twice after a lost answer: [compatibility](../architecture/api-stability.md#versions-together).

## Portability

`tests/s34/portability.test.ts`, on both stores.

| From → to | Everything arrives | The same gate decisions afterwards |
| --- | --- | --- |
| Files → files | Pass | Pass |
| Files → PostgreSQL | Pass | Pass |
| PostgreSQL → files | Pass | Pass |
| PostgreSQL → PostgreSQL | Pass | Pass |

| Attempt | Answer |
| --- | --- |
| Cut short, not an archive, unknown version, version 1.0.0 | 422, nothing stored |
| A record changed, removed or added | 422, nothing stored |
| The same with new checksums that fit | 422, because the records do not fit each other |
| A signature moved to another project or run | 422 |
| Too large, too deep, reserved property names | 413 or 422 |
| The project exists, or an id is taken | 409, nothing overwritten |
| Text with the form of a credential | 422 on import |
| The server is killed at any step of an import | Nothing or all: `scripts/qualify-crash.mjs`, 32 cases on files, 27 on PostgreSQL |
| 2,000 runs in one archive | Pass |

**What does not carry over:** keys. A runner whose public key is in the archive can go on signing after it gets a new credential. A revoked one cannot.

## API and lint

| Check | Result |
| --- | --- |
| `tests/s34/malformedRequests.test.ts`: every route that reads JSON, with damaged JSON and wrong types | 400 with a code, no internals. The key is checked first |
| `tests/s34/publicApi.test.ts`, `tests/s29/scopedAccess.test.ts` | A project key learns the version and its own routes, and reaches no other |
| `npm run lint`, now with TypeScript | 0 errors, 132 warnings, which may only become fewer (D28) |

## Reference application

[`examples/release-gate`](../../examples/release-gate/README.md), copied out of the repository, against the **installed** server: 20 steps on [files](s34-reference-files.json) with the packed SDK, and on [PostgreSQL](s34-reference-postgres.json).

| Asked for | Shown |
| --- | --- |
| Capture, successful and failed runs | Yes. A failed run never passes |
| Reliability summary for another application | Yes, with a key that only reads |
| Campaign, baseline, regression, release blocked | Yes. Exit codes 0, 1, 2 and 3 |
| Export and recovery on another server | Yes. The same decisions there |
| No import from Reeprov's source | Checked by the test |

## Upgrade and recovery

`npm run test:upgrade` starts the real Sprint 33 release, records with it, and then starts the installed package on its data: [files](s34-upgrade-files.json), [PostgreSQL](s34-upgrade-postgres.json). Old records, keys and baselines work. The backup, restored, is read by the old release.

## Documentation

`npm run test:guide` runs the blocks of the [developer guide](../developer-guide.md) as printed, in one shell with an empty home directory: 18 of 20 locally with PostgreSQL. Hosted also runs the Docker block. The block that clones the public repository is not run by the script. The job does the same steps (`npm ci`, `npm run build`, `npm run release:build`) on its own checkout.

## Everything before this sprint

| Check | Local |
| --- | --- |
| Vitest with PostgreSQL | 2,637 passed, 6 skipped |
| SDK tests, local trust, three agents, connectivity | Pass |
| Golden lifecycle, replay, crash, on both stores; two servers | Pass |
| Moody Blues, pinned snapshot `516b633`, on both stores | Pass |
| Browser | Pass |

## Not verified

- Installing 0.2.0 from npm, PyPI or a container registry
- Any developer outside the project ([protocol](external-adoption-protocol.md): not started)
- The server package on macOS, or Node.js other than 22. Anything on Windows
- PostgreSQL other than 16, and managed PostgreSQL
- An upgrade on an existing container volume
- A release of Moody Blues: there is none
- A live model. No test used one
