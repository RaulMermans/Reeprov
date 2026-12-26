# Sprint 27 acceptance

What was run, where, and what it showed. "Local" is a Linux container with Node 22, Python 3.10 to 3.13 and PostgreSQL 16. Report: [Sprint 27](../sprints/S27-universal-connectivity.md).

## Connectivity matrix

`npm run test:connectivity` gives each method an empty directory, a project and a scoped key. It runs the script that onboarding shows, unchanged except for pinning the version under test, then the shipped example and the refusals, and reads the canonical run back from a production server. Then it kills the server, starts it again and compares every run. A package that cannot be installed is a failure.

| Method | Clean install | Real runtime | HTTP ingestion | Persistence | Security | Hosted CI | Classification |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TypeScript SDK, npm 0.1.0-beta.1 | Pass | Node program, strict `tsc` | Pass | Pass | Pass | Linux, macOS | QUALIFIED for capture |
| TypeScript SDK, repository | Packed archive | Same | Pass | Pass | Pass | Linux, macOS | QUALIFIED for capture |
| Python SDK, PyPI 0.1.0b1 | Pass | Python program, 3.10 to 3.13 | Pass | Pass | Pass | Linux, macOS | QUALIFIED for capture |
| Python SDK, repository | Built wheel | Same | Pass | Pass | Pass | Linux, macOS | QUALIFIED for capture |
| REST | Nothing to install | `curl` and Node | Pass | Pass | Pass | Linux, macOS | QUALIFIED |
| OTLP, Node exporter 0.57.2 | `npm ci` | Official exporter, JSON | Pass | Pass | Pass | Linux, macOS | QUALIFIED, observation only |
| OTLP, Python exporter 1.46.2 | `pip` | Official exporter, protobuf | Pass | Pass | Pass | Linux, macOS | QUALIFIED, observation only |
| LangGraph 1.3.6 | `pip`, Python 3.11+ | Real `StateGraph`, scripted model | Pass | Pass | Pass | Linux, macOS | QUALIFIED, observation only |
| OpenAI Agents 0.30.0 | `pip` | Real `Runner`, scripted model | Pass | Pass | Pass | Linux, macOS | QUALIFIED, observation only |
| Webhook | Nothing to install | HTTP client. **Not n8n** | Pass | Pass | Pass | Linux, macOS | QUALIFIED as REST |
| Offline import | Nothing to install | JSON files | Pass | Pass | Pass | Linux, macOS | QUALIFIED, observation only |

"Security" is the same for every row: a wrong, a missing and a revoked key get 401, another project's key 403, and nothing is stored.

## What was proven for each method

| Method | Capabilities |
| --- | --- |
| All SDKs | Run start, completion and failure; model call; tool call; failed tool with its error; boundaries; duplicate event stored once; conflicting event refused, first record kept; retry after a 503 and after a lost answer; a wrong key raises when failing closed and stays silent when failing open |
| Repository SDKs only | Acknowledgements; handoff; registered checkpoint; a retried boundary stored once |
| Published SDKs only | After a lost answer, one boundary was stored twice (D23). Not claimed: checkpoints, host replay, forks |
| REST | One outcome per event in a mixed batch (207); malformed JSON 400; a run id of another project 409; no read or delete with an ingest key; a storage failure is a 5xx, not an acknowledgement |
| OTLP | Plain, gzip and (Python) deflate; parent and child spans; two traces in one flush; an unfinished trace stays open; resent spans change nothing; a secret in an attribute is not stored; 1,003 spans report 3 rejected; invalid JSON, protobuf and content type refused; more than 4 MB 413 |
| LangGraph | Only the branch taken; node, tool and model hierarchy; tool error and failed run; one checkpoint observed, not restorable; the graph runs without Reeprov; its export imports as the same execution |
| OpenAI Agents | Tool failure and recovery; handoff with both agents; agents as tools, attributed to the right agent; an inner failure that the outer agent survives; turn limit as a failed run; the agent runs without Reeprov; its export imports as the same execution |
| Webhook | The same delivery ten times at once is stored once |
| Import | OTLP, events, both adapters, a run artifact exported by this server; repeated import 409 and unchanged; over 2 MB 413; not JSON, malformed or unknown 400; shell and JavaScript text in a file is not executed |

Every method records a completed `lookup_account` tool call, and the canonical run says so in the same words. No observation-only method produced a boundary, a restorable checkpoint or a replayable tool call.

Records of the local runs: [files](s27-connectivity-files.json) with Python 3.13, [PostgreSQL](s27-connectivity-postgres.json) with Python 3.12.

## Commands and results

| Check | Command | Local result |
| --- | --- | --- |
| Default gate | `npm run ci` | Pass: 2,292 tests, 23 skipped (22 need PostgreSQL, 1 a live model) |
| Whole suite with PostgreSQL present | `REEPROV_TEST_DATABASE_URL=… npx vitest run`, in three shards | Pass: 2,314 tests, 1 skipped (live model) |
| Connectivity, files and PostgreSQL | `npm run test:connectivity` | 11 of 11 methods, 76 checks, on each |
| Connectivity, Python 3.10 | The same with `--only` for five methods | Four pass. LangGraph 1.3.6 cannot be installed there, and the script failed as it should |
| Local trust from the network | `npm run test:local-trust` | 13 refused, 1 allowed |
| Golden lifecycle, files and PostgreSQL | `npm run test:golden` | 14 of 14 on each |
| Three agents | `npm run test:qualify` | Pass |
| SDK suites | `npm run test:sdk` | TypeScript 4, Python 12, all pass |
| Browser acceptance | Playwright 1.57 | 15 pass, 1 skipped: the hosted demo needs a public URL |

## Hosted CI

On `30a1197`, in [pull request 65](https://github.com/RaulMermans/Reeprov/pull/65): the default gate, browser acceptance, data integrity and golden lifecycle on both stores, three-agent qualification, SDK validation, both container images, and connectivity with local trust. Every job passed. Connectivity ran on:

| System | Python | Store | Methods |
| --- | --- | --- | --- |
| Ubuntu 24.04 | 3.13 | PostgreSQL | All 11 |
| Ubuntu 24.04 | 3.12 | Files | All 11 |
| Ubuntu 24.04 | 3.11 | Files | All 11 |
| macOS 15, Intel | 3.13 | Files | All 11 |
| Ubuntu 24.04 | 3.10 | Files | Both Python SDKs, Python OTLP exporter, OpenAI Agents. LangGraph needs 3.11 |

A first run asked for an Apple silicon runner. GitHub had none, and the job never started.

## Not verified

- A live model with any framework. All models were scripted, and the scripted OpenAI model emits no generation span, so that adapter's model calls were not seen from a real run.
- n8n, CrewAI, the Claude Agent SDK, LangGraph.js, the TypeScript Agents SDK, and framework versions other than the pinned ones.
- Windows, macOS on Apple silicon, and IPv6 connections from another machine. IPv6 addresses are covered by unit tests; the container has no IPv6.
- `personal_local` behind a real reverse proxy. Forwarded headers were tested; a proxy that sends none is documented as unsupported.
- The current SDK versions from a registry: they are not published.
- Two servers on one database.
