# API stability

What you can build on, in version 0.2.0-beta.1. The public contracts are **frozen as the candidate for 1.0**: a test compares every change with [`docs/contracts/frozen.json`](../contracts/frozen.json). `GET /api/contracts` tells any project key the versions of a running server and the routes that project keys open. Check `api.version` when your application starts.

| Class | Promise |
| --- | --- |
| **Public** | A change that breaks a client gets a new version of that contract, and an entry in the [changelog](../../CHANGELOG.md) |
| **Experimental** | Can change in any release |
| **Internal** | No promise. Do not call or import it |

| Interface | Class | Version | Described in |
| --- | --- | --- | --- |
| Capture over HTTP, `/v1/traces` | Public | `api.version` 1, boundary contract 1.0 | [HTTP API](../api-reference.md), [OpenTelemetry](../integrations/opentelemetry.md) |
| Reading runs, reliability summaries and decisions with a project key | Public | `api.version` 1 | [External applications](../integrations/external-applications.md) |
| Evaluation and release gate, its reason and exit codes | Public | `api.version` 1 | [Release gate](../evaluation/release-gate.md), [datasets](../evaluation/datasets.md) |
| What each project key may do | Public | `api.version` 1 | [Access control](access-control.md) |
| Replay host adapter, signed results | Public, TypeScript only | Host contract 1.0 | [Replay contracts](../replay/host-contract.md) |
| Project archive | Public | `reeprov.project` 2.0 | [Portability](../operations/project-portability.md) |
| `@reeprov/client`, `reeprov-client` | Public | Package version | [TypeScript](../../packages/client-typescript/README.md), [Python](../../packages/client-python/README.md) |
| `reeprov` commands named in the [developer guide](../developer-guide.md) | Public | Package version | `reeprov --help` |
| Other commands, other routes for the owner's key | Experimental | | |
| Studio pages, `lib/`, `components/`, database tables, files in the store | Internal | | |

## Versions

- **Packages** follow semantic versioning from 1.0.0 on: a breaking change of a public interface needs a new major version. Before 1.0.0, a beta can break one, with a changelog entry that says how to change your code.
- **Contracts** have versions of their own, because servers and clients are upgraded at different times. A server that speaks a new `api.version` goes on answering the previous one for at least one major release.
- **Deprecated** parts work until the next major release, and the changelog names what replaces them.

| Change | Compatible? |
| --- | --- |
| A new route, optional request field, answer field, SDK method or optional argument | Yes |
| A new status, reason code or error code | Yes. Clients treat an unknown one as "not decided" |
| Removing or renaming anything public, another type, a new required field | **No** |
| Refusing a request that was accepted | **No**, except to close a security hole |
| Another exit code or decision for the same evidence | **No** |
| An older server that is asked to read a newer archive or database | Refused, never guessed |

Not promised: the text of messages, the order of fields, times, the explanations in a decision's `report`, and generated ids.

**How it is kept.** `tests/contracts/freeze.test.ts` runs with `npm run ci`. It sends the requests in [`http-requests.json`](../contracts/http-requests.json) to the real routes, and compares answers, schemas, SDK declarations, key permissions, reason codes and commands with the frozen file. An addition is recorded with `npm run contracts:freeze`. The command refuses a breaking change without `--breaking`, which goes with a new contract version.

## Rules for a client

- Ignore fields that you do not know. New ones are not a new version.
- Treat an unknown status or reason code as "not decided", never as success.
- Read `error` in an answer, not the text of `message`.
- Capture is strict: a field that the server does not know is refused or reported in the acknowledgement, not dropped silently.

## Versions together

| Server | SDK 0.1.0 (published) | SDK 0.2.0-beta.1 / 0.2.0b1 |
| --- | --- | --- |
| 0.2.0-beta.1 | Works, capture only. After a lost answer it can store one boundary twice | Works. Tested from the packed files |
| 0.1.0-beta.1 | Works | Not supported: upgrade the server first |

The npm package `reeprov` of the server is built and tested, and **not published**. Neither are the 0.2.0 SDKs. [Publication checklist](../releases/publication-checklist.md).

## What replay does not promise

Replay answers calls from a recording. It does not restore a process, and it is not a sandbox. [Limits](../replay/host-contract.md).
