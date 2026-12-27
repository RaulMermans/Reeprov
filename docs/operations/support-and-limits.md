# Support and limits

What was tested, what was measured, and which setup we recommend. "Qualified" means that the built packages went through the [whole lifecycle](../../scripts/qualify-lifecycle.mjs) there: install, record, replay, restore, evaluate, block a release, move to another server. Results: [Sprint 35 acceptance](../testing/S35-acceptance.md).

## Platforms

| Qualified | Versions | How |
| --- | --- | --- |
| Linux x64 (Ubuntu 24.04) | Node.js 20, 22, 24, 26 | Hosted CI on every pull request |
| Linux arm64 (Ubuntu 24.04) | Node.js 22 | Same |
| macOS 15, Apple silicon | Node.js 22, 24 | Same |
| macOS 15, Intel | Node.js 22 | Same |
| Windows Server 2025 | Node.js 22, 24 | Same |
| Python SDK | 3.10 to 3.14 | Same, spread over the systems above |
| Storage in files | Every system above | Same |
| PostgreSQL | 14 to 18, on Linux | Same, recorded there and restored to files, and the other way round |
| Container, linux/amd64 | The image from `Dockerfile` | Same, with the volume of an earlier image, `kill -9`, and a restored copy |

| Partially qualified | What is missing |
| --- | --- |
| A server on macOS or Windows with PostgreSQL | Only files were combined with those systems |
| PgBouncer 1.22 in transaction mode | One run by hand, not repeated by CI |
| Studio in a browser | Chromium on Linux only |
| Container, linux/arm64 | The image was not built. The package runs on that system |
| Windows 10 and 11 | Only Windows Server was tested |

**Unsupported:** connection poolers in statement mode, several servers on one store directory over a network file system, Node.js before 20, Python before 3.10, serverless hosts for anything but a demo.

**Not tested, so not claimed:** managed PostgreSQL services, read replicas, Linux without glibc outside our image, Kubernetes, FreeBSD, load balancers that split one upload.

## Recommended setups

| You have | Use |
| --- | --- |
| One developer | The package in personal local mode, with files |
| A team, or up to 10 agents that record at once | One server in self-hosted mode behind HTTPS, with files and a daily copy, or PostgreSQL |
| More agents, or no lasting disk | PostgreSQL, and one or more servers |
| A public address | HTTPS and a limit on requests in the proxy, an owner's key of 32 or more random characters |

Give a server **1 GB** of memory, and 2 GB if you record payloads of many megabytes or move large projects. Each server opens at most 5 connections to PostgreSQL.

**PgBouncer** works in session mode. In transaction mode it needs `max_prepared_statements` in PgBouncer, or `?prepare=false` at the end of `DATABASE_URL`. Without either, requests fail with 503. We tested that with PgBouncer 1.22.

| Variable | Default | For |
| --- | --- | --- |
| `REEPROV_MAX_REQUEST_MB` | 32, at most 400 | One JSON request |
| `REEPROV_MAX_ARCHIVE_MB` | 128, at most 400 | One project archive |

## Measured

With `npm run measure:operations`: one machine with 4 processors and 16 GB, Node.js 22, a server, its database and the simulated agents all on it. Synthetic runs of 10 calls. **These are observations, not guarantees.** Run it on your machine.

| | Files | PostgreSQL |
| --- | --- | --- |
| 1 agent: requests per second, 95 % faster than | 76, 21 ms | 107, 14 ms |
| 10 agents at once | 114, 163 ms | 212, 74 ms |
| 50 agents at once | 116, **1.6 s**, slowest 8.1 s | 241, 315 ms |
| 50 agents, two servers | Not supported | 360, 200 ms |
| Stored for one run of 10 calls | 29 KB | 38 KB |
| One more call in a run that has 100, 1,000, 3,000 | 22, 138, 417 ms | 19, 167, 535 ms |
| One payload of 1, 10, 25 MB | 32, 183, 518 ms | 27, 205, 562 ms |
| Gate decision with 1, 20, 100 cases, median | 9, 50, 195 ms | 13, 53, 213 ms |
| The same, slowest | 49, 203, 943 ms | 53, 235, 988 ms |
| Export, then import | 14 MB: 1.4 s, 2.6 s | 18 MB: 1.9 s, 3.7 s |
| Most memory of the server | 563 MB | 597 MB |

What follows from it:

- **Files serialize writes.** Beyond about 10 agents at once, use PostgreSQL.
- **A run is stored as one record,** so each call costs more than the one before. Split work of thousands of calls into several runs. Above 3,000 nothing was measured.
- **Archives are held in memory** by both servers.
- Nothing deletes old runs by itself. Delete runs, or plan the disk: 1 million such runs would be about 30 to 40 GB, by calculation.

## Limits of the function

| | |
| --- | --- |
| Replay | TypeScript and JavaScript agents that take their model and tools as arguments. It is not a sandbox |
| Python | Records and evaluates. No replay |
| OpenTelemetry | Observations. Never replayable |
| Users | One owner, and keys for programs. No accounts, no log per person |
| Keys | One project each |
| Ids | A suite, dataset or policy id exists once on a server |
| Support | Community, through GitHub. No service level |

[Everything else, with its evidence](../CAPABILITIES.md)

## Before you deploy

- **A private server with PostgreSQL migrates its database with the first request** after an upgrade. Back up first, and stop servers of earlier releases. [Upgrade and recovery](migration-and-recovery.md)
- **For maintainers: a merge to `main` starts Google Cloud Build, which deploys the public demo.** That trigger is configured in Google Cloud, not in this repository. The demo has no database and makes its data new at every start, so nothing is migrated. A service with `DATABASE_URL` that is built from `main` would be migrated by its first request after the deployment, without a backup. Do not connect one.
