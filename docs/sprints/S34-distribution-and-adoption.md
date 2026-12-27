# Sprint 34: distribution, developer experience and external adoption

**Verdict:** `SPRINT_34_DISTRIBUTION_READY_EXTERNAL_QUALIFICATION_PENDING`, on condition that hosted CI passes on the last commit of the pull request. Nothing was published, and nobody outside the project has tried it.

Started from `0887f43` on `main`, the merge of Sprint 33. Evidence and matrices: [acceptance](../testing/S34-acceptance.md).

## Summary

- The server, Studio and the command are one npm package that runs from any directory. It and both SDKs are installed into empty directories by CI and used there.
- A project moves between servers, and between files and PostgreSQL, with everything its decisions are made from. [Portability](../operations/project-portability.md)
- One [developer guide](../developer-guide.md) goes from an empty machine to a blocked regression, a moved project and an upgrade. CI runs its commands as printed.
- Damaged requests get a 400. Lint covers TypeScript.
- Another application can find out what it may read, and in which version, from the server itself. [External applications](../integrations/external-applications.md)

## Defects found and fixed

| Defect | Effect | Test |
| --- | --- | --- |
| The packed command lacked three files that a checkout has | It crashed when installed | `scripts/qualify-distribution.mjs` |
| The server only started from its own directory | An installed server found no build | `scripts/__tests__/startAgentpulse.test.ts` |
| Export left out payloads above 4 KB, replays and decisions, and there was no import | A project could not be recovered | `tests/s34/portability.test.ts` |
| PostgreSQL did not store the canonical family of a recorded evaluation, and lists came in another order than with files | The two stores gave different evidence for one project | The same |
| A lineage that names no root run showed none | Its root was unknown | The same |
| Damaged JSON and wrong types gave 500 on owner routes, some with internal messages (D25) | Clients saw a server failure for their own mistake | `tests/s34/malformedRequests.test.ts` |
| The scanner counted agents where it meant workflow stages with an evaluation | A wrong score explanation. Found by linting TypeScript | Lint |
| The deployment guide said that an ingest key lists runs, and that an older release runs on a newer database | Both are refused | Corrected |

## Architecture

- No new engine. Import writes through the existing stores in one `withStoreTransaction`, and new decisions come from `decideRelease`.
- One list, `lib/projects/portability/kinds.ts`, says what belongs to a project. A test fails if a new collection is in neither the archive nor the list of exclusions.
- `GET /api/contracts` is made from the access rules that the server enforces, so the two cannot differ.
- PostgreSQL schema 3 adds one table (`ap_project_imports`) and one column (`ap_eval_results.canonical_family`). Files need no step.
- No embedded dashboard, MCP server, or integration for one consumer.

## Pending

Each needs the owner, and none is an engineering task.

| Open | Needs |
| --- | --- |
| Publishing the SDKs (D21), and perhaps the server package and image | [Approval, and accounts](../releases/publication-checklist.md) |
| A public repository for the sample (D35) | Approval |
| Three outside developers (D37) | [Participants](../testing/external-adoption-protocol.md) |
| A Moody Blues release (D36) | Its owner. The roadmap does not make it a condition for V1.0. Until then only the pinned snapshot is tested |

## Limits

- Installing from npm and PyPI was not tested for 0.2.0: the packages are not there. The tests install the same files from disk, with dependencies from the registries.
- The reference application was written by the authors of Reeprov. It uses only packages and HTTP, but it is not independent evidence.
- The server package was tested on Linux with Node.js 22 only.
- The server package is not the same byte for byte when built twice, because Next.js puts new ids and keys into each build. The SDKs and the sample are.
- An archive's checksums show damage, not who wrote it.
- Upgrades were tested from Sprint 28 and Sprint 33, and not on a container's existing volume.
- The security review was done by the author, not independently.

## Deployment

This sprint merged, published and deployed nothing. **Merging to `main` starts a Cloud Build that deploys the public demo.** The demo has no database, so nothing is migrated there. A private server with `DATABASE_URL` goes to schema 3 with its first request: back up first.

On `0887f43` that build succeeded, and so did every check except `connectivity (macos-15-intel, …)`. GitHub had no machine for it, so it never started. The same job had passed on the pull request before the merge.

## Proposed Sprint 35

1. Publish, if approved, and repeat the installation from the registries.
2. The adoption test, and fixes for what it finds.
3. The release matrix on the exact candidate, with an independent security review.
4. API freeze: decide which experimental commands and routes stay.
5. Size of the server package and image (D38).
