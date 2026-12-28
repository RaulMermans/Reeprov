# Sprint 35: V1.0 release qualification

**Verdict:** `SPRINT_35_ENGINEERING_QUALIFIED_EXTERNAL_VALIDATION_PENDING`, on condition that hosted CI passes on the last commit of the pull request. **Reeprov is not ready for V1.0.** What is missing needs other people, not more engineering: publication, three outside developers, and an independent security review.

| Qualification | State |
| --- | --- |
| Engineering | Qualified |
| Distribution | **Pending.** The files are built once, tested, and ready to publish. Nothing was published, so nothing was installed from npm or PyPI |
| Adoption | **Pending.** No outside developer has tried it |
| Security | **Pending.** An internal campaign, whose findings are fixed. No independent review |

Started from `4b23ec2` on `main`, the merge of Sprint 34, with every hosted check passing, also the Cloud Build that the merge started. Evidence: [acceptance](../testing/S35-acceptance.md).

## What changed

- **One campaign with the packages, not the source.** [`qualify-lifecycle.mjs`](../../scripts/qualify-lifecycle.mjs) installs the built files into empty directories and goes from the installation to an upgrade, in 18 steps. CI runs it with the same files on Linux, macOS and Windows, with four Node.js versions and five PostgreSQL versions.
- **Frozen contracts.** A test compares the HTTP API, SDKs, schemas, permissions, decisions, exit codes and commands with a recorded state, and refuses what would break a client. [Policy](../architecture/api-stability.md)
- **What is tested is what is published.** The release workflow no longer builds. It takes the files of a CI run on `main`, and afterwards compares what npm and PyPI serve with them, byte for byte.
- **Upgrades from the only published release,** 0.1.0-beta.1, with its published SDK, on files, PostgreSQL and a container volume, and back.
- **Measured limits** and recommended setups: [support and limits](../operations/support-and-limits.md).
- A [security dossier](../security/security-dossier.md) with a brief for a reviewer, an [HTTP reference](../api-reference.md), and a sample project that checks itself.

No engine, no integration for one application, and no new product function was added.

## Defects found and fixed

| Defect | Effect | Test |
| --- | --- | --- |
| **The gate script did nothing and exited with 0** when the path that started it had a symbolic link in it | A pipeline would have released without a decision. Found on macOS | `tests/s35/gateScript.test.ts` |
| Recorded `javascript:` addresses could become links | One click could run foreign code in the owner's session | `tests/s35/adversarial.test.ts` |
| JSON bodies had no size limit, also without a key | A few requests could stop a server | The same |
| Text with U+0000 made PostgreSQL refuse a record forever | Evidence was lost | The same |
| Slow patterns, deep nesting, `__proto__`, changes from another origin, unredacted `redis://` | [Dossier](../security/security-dossier.md#findings-of-sprint-35) | The same |
| Every added call scrubbed and wrote a long run several times, and looking for forks opened every run | Twice to three times slower than now | `npm run measure:operations` |
| The image held development packages and the build cache | Larger image, more to attack | `scripts/qualify-container.mjs` |
| The guide said that nothing is tested on Windows, and `SECURITY.md` named only 0.1 as supported | Wrong | Corrected |

## Debt

Nothing that waits for a person was closed. D32, D33, D38 and D39 were measured or tested, and are smaller. New: D40, the missing independent review, which **blocks V1**, and D41, serialized writes with files. [Register](../TECHNICAL_DEBT.md)

## Final gate

V1.0 may be released when every row says "Yes".

| Condition | Holds? |
| --- | --- |
| Mandatory engineering criteria pass | Yes |
| Hosted CI passes on the exact revision that is released | Repeat on the release commit |
| Compatibility contracts are frozen | Yes |
| Upgrade and recovery are qualified | Yes |
| No known defect that blocks a release | Yes |
| Distributed packages verified from their registries (D21) | **No.** Needs approval to [publish the prerelease](../releases/publication-checklist.md) |
| Three independent developers finished the [protocol](../testing/external-adoption-protocol.md) (D37) | **No.** Needs participants |
| [Independent security review](../security/security-dossier.md#independent-review), nothing critical or high open (D40) | **No.** Needs a reviewer |
| The owner approves V1.0 | **No** |

In this order: publish 0.2.0-beta.1, then the developers and the reviewer, who both need it, then fix what they find as 0.2.0-beta.2, then 1.0.0.

## Limits

- The internal security campaign, the sample and all tests were made by the authors of Reeprov.
- "Tested on Windows" means the packages and the lifecycle on files. Studio was tested in Chromium on Linux only. PostgreSQL was combined with Linux only.
- PgBouncer and the measurements were run by hand on one machine.
- The arm64 container image was not built.
- The replay runner exists for TypeScript and JavaScript only.
- "Works with Moody Blues" is still said of a pinned snapshot, not of a release (D36).

## Deployment

This sprint merged, published and deployed nothing. **Merging to `main` starts Google Cloud Build, which deploys the public demo.** The demo has no database, so nothing is migrated. The database schema is still version 3: coming from Sprint 34 there is no migration, coming from an earlier release it happens with the first request. Back up first.

## After V1.0

Nothing here is needed for V1.0, and nothing was added to the mandatory roadmap.

1. Watch what the first outside users need, before anything below.
2. Store a run in parts (D29, D32), which also makes large archives cheaper (D39).
3. Notifications and browser tokens, if an application asks: [extension points](../integrations/external-applications.md#possible-later).
4. Sprints 30 and 31.
