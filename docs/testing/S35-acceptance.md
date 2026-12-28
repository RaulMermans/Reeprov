# Sprint 35 acceptance

What was run and what it showed. "Hosted" is a job of the pull request. "Local" is a Linux container with 4 processors, Node.js 22.24, Python 3.13 and PostgreSQL 16. All data is synthetic. No paid model and no special hardware was used.

## Baseline

`4b23ec2`, the merge of Sprint 34: every hosted check passed, also `connectivity (macos-15-intel, …)` and the Cloud Build that the merge started. PostgreSQL schema 3, archive 2.0, API 1, host contract 1.0, boundary contract 1.0. Published then and now: `@reeprov/client` 0.1.0-beta.1, `reeprov-client` 0.1.0b1, GitHub release `v0.1.0-beta.1`.

## The lifecycle, from the packages

[`qualify-lifecycle.mjs`](../../scripts/qualify-lifecycle.mjs) uses only the files of `dist/release` and what they install. Recorded in [files, restored in PostgreSQL](s35-lifecycle-files-to-postgres.json), and [the other way round](s35-lifecycle-postgres-to-files.json).

| Step | Shown |
| --- | --- |
| 1 to 3 | Checksums match, the server starts, a project with four kinds of keys and a signing key |
| 4, 5 | TypeScript, Python and telemetry only. A success, a wrong decision and a crash are kept. **Telemetry alone stays unsupported for replay** |
| 6 to 8 | A signed offline replay without a repeated side effect, a restored checkpoint, a fork with the fix, and an improvement that the server verified |
| 9, 10 | A released dataset cannot change (409). Only the owner approves a baseline |
| 11 to 13 | The pipeline refuses the regression (exit code 1) and accepts the correction (0) |
| 14 | A read-only key reads the results and can do nothing else |
| 15 to 17 | Exported, restored in the other kind of store, intact, and **the same decisions** |
| Restart | After `kill -9` everything is there |
| 18 | The package of Sprint 34 is replaced on the store that it wrote |

Step 18 runs locally. In CI the job `upgrade-from-published` covers upgrades.

## Platforms

Each hosted job installs **the same files**, made once by the job `distribution`. 17 steps each.

| System | Node.js | Python | Result |
| --- | --- | --- | --- |
| Ubuntu 24.04, x64 | 20, 22, 24, 26 | 3.10, 3.13, 3.14, 3.11 | Pass |
| Ubuntu 24.04, arm64 | 22 | 3.12 | Pass |
| macOS 15, Apple silicon | 22, 24 | 3.13, 3.14 | Pass |
| macOS 15, Intel | 22 | 3.12 | Pass. **Failed at first**: the gate script |
| Windows Server 2025 | 22, 24 | 3.12, 3.13 | Pass |
| PostgreSQL 14, 15, 16, 17, 18 | 22 | | Pass, both directions |
| [PgBouncer 1.22](s35-lifecycle-pgbouncer.json), transaction mode | 22 | 3.13 | Local. Fails without the [setting](../operations/support-and-limits.md#recommended-setups), passes with it |

What is not covered: [support and limits](../operations/support-and-limits.md#platforms).

## Upgrade, backup and recovery

| From | Files | PostgreSQL | Container volume |
| --- | --- | --- | --- |
| 0.1.0-beta.1, with its SDK from npm | [Pass](s35-upgrade-published-files.json), hosted too | [Pass](s35-upgrade-published-postgres.json), hosted too | Pass, hosted |
| Sprint 34 | [Pass](s35-upgrade-s34-files.json) | [Pass](s35-upgrade-s34-postgres.json) | Not run |

Each one: old records read unchanged, the old key and SDK go on recording, and the backup restored is read by the **old** release.

## Contracts

`tests/contracts`: requests of a version 1 client against the real routes, compared with [`frozen.json`](../contracts/frozen.json). Additions pass once they are recorded. Removing a field, changing a type, refusing what was accepted, and changing an exit code fail. The rule itself is tested with one example of each.

## Security

[Dossier](../security/security-dossier.md). Internal: 10 findings, 3 of them high, all fixed except one low that became a warning. `npm audit`: no known vulnerability in either lockfile of the repository. **Independent review: none.**

## Operations

[Files](s35-operations-files.json), [PostgreSQL](s35-operations-postgres.json), and [what follows from them](../operations/support-and-limits.md#measured).

## Release matrix

The [matrix of Sprint 26](S26-acceptance.md#release-qualification-matrix), for the packages as built here.

| Area | Result |
| --- | --- |
| Default gate, data integrity, crash campaign, signed results, two servers, golden lifecycle, connection methods, replay, browser | Hosted pass |
| Release gate in CI | Hosted pass, with the sample in this repository. The public repository waits for approval |
| Moody Blues | Hosted pass with the pinned snapshot. There is no release |
| Container, with an upgrade on an existing volume | Hosted pass |
| Backup and restore on the release candidate | Pass |
| Operating systems | Linux, macOS and Windows |
| Registry packages | **Open.** 0.1.0 passes from the registries. The candidate is not there |
| Security review, independent | **Open** |
| Nothing marked "Blocks V1" | **Open:** D21, D37, D40 |

## Everything together

| Check | Result |
| --- | --- |
| Vitest with PostgreSQL, local | 2,683 passed, 6 skipped |
| `npm run ci` | Hosted pass |
| Release gate with the sample, 21 steps | Pass |
| Browser, under the new content security policy | 17 passed, 1 skipped: it needs the hosted demo |

## Not done

- Nothing was published, so nothing was verified from a registry.
- No outside developer took part. No times, quotes or numbers were made up for them.
- No independent person looked at the security.
