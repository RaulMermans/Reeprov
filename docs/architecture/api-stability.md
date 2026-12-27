# API stability

What you can build on, for version 0.2.0-beta.1. `GET /api/contracts` answers any project key with the versions of a running server and the routes that project keys open. Check `api.version` when your application starts.

| Class | Promise |
| --- | --- |
| **Public** | A change that breaks a client gets a new version of the contract and an entry in the [changelog](../../CHANGELOG.md). In the beta it can still happen between releases |
| **Experimental** | Can change in any release |
| **Internal** | No promise. Do not call or import it |

| Interface | Class | Version | Contract |
| --- | --- | --- | --- |
| Capture over HTTP, `/v1/traces` | Public | `api.version` 1, boundary contract 1.0 | [Integration guide](../INTEGRATION_GUIDE.md), [OpenTelemetry](../integrations/opentelemetry.md) |
| Reading runs, reliability and decisions with a project key | Public | `api.version` 1 | [External applications](../integrations/external-applications.md) |
| Evaluation and release gate | Public | `api.version` 1 | [Release gate](../evaluation/release-gate.md), [datasets](../evaluation/datasets.md) |
| Replay host adapter, signed results | Public, TypeScript only | Host contract 1.0 | [Replay contracts](../replay/host-contract.md) |
| Project archive | Public | `reeprov.project` 2.0 | [Portability](../operations/project-portability.md) |
| `@reeprov/client`, `reeprov-client` | Public | Package version | Their READMEs |
| `reeprov` commands named in the [developer guide](../developer-guide.md) | Public | Package version | `reeprov --help` |
| Other commands, other routes for the owner's key | Experimental | | |
| Studio pages, `lib/`, `components/`, database tables, files in the store | Internal | | |

## Rules for a client

- Ignore fields that you do not know. New ones are not a new version.
- Treat an unknown status or reason code as "not decided", never as success.
- Read `error` in an answer, not the text of `message`.
- Capture is strict: a field that the server does not know is refused or reported in the acknowledgement, not dropped silently.

## Versions together

| Server | SDK 0.1.0 (published) | SDK 0.2.0-beta.1 / 0.2.0b1 |
| --- | --- | --- |
| 0.2.0-beta.1 | Works, capture only. After a lost answer it can store one boundary twice | Works. Tested from the packed files |
| Earlier than Sprint 13 | Works | Not tested |

The npm package `reeprov` of the server is built and tested, and **not published**. Neither are the 0.2.0 SDKs. [Publication checklist](../releases/publication-checklist.md).

## What replay does not promise

Replay answers calls from a recording. It does not restore a process, and it is not a sandbox. [Limits](../replay/host-contract.md).
