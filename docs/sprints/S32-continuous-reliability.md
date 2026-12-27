# Sprint 32: release gates in CI, and datasets that do not change

**Verdict:** open until hosted CI passes on the last commit. Everything else that `SPRINT_32_CONTINUOUS_RELIABILITY_QUALIFIED` needs is there, within the [limits](#limits) and with one [pending item](#pending).

Started from `01dedbc` on `main`. All 12 of its checks had passed, among them the Cloud Build that its merge started. Evidence and matrices: [acceptance](../testing/S32-acceptance.md).

## Summary

A project outside Reeprov can now block its own release: it records its agent on the cases of a dataset, asks a server with a key that can do nothing else, and gets an exit code. A regressed agent is refused, the corrected one is accepted, and missing evidence never passes. [Guide](../integrations/ci-release-gate.md), [contract](../evaluation/release-gate.md).

## Debt

| Debt | Before | Now |
| --- | --- | --- |
| D7 | "Experiment" meant two things | An experiment belongs to an investigation. The runner is an evaluation campaign. Old names work and are deprecated ([ADR 0012](../adr/0012-evaluation-campaigns-and-datasets.md)) |
| D11 | A dataset could change within its version | A released version never changes. Older datasets stay readable and need one explicit release before they gate |
| D34, D35 | | New: ids are unique for a server, not for a project; the sample is in this repository |

Blocking V1: D21 only, which needs approval to publish. [Debt list](../TECHNICAL_DEBT.md).

## Defects found and fixed

Each has a test in `tests/s32` or `tests/browser/s32-release-gate.spec.ts`, or a step in `npm run test:release-gate`.

| Defect | Effect |
| --- | --- |
| A case that had no run on either side was left out | The gate could pass without having measured it |
| Coverage and the rule for missing evidence were stored in the policy and never read | Same |
| Missing evidence counted as a regression, and unfinished runs were graded | A wrong reason, or a verdict about half a run |
| Regressions were looked for only in whole cases | A new failure inside a case that already failed passed unseen |
| The severity of a failed check was ignored | A critical failure looked like any other |
| Pass rates were compared over different cases | A missing case looked like a loss of quality |
| An unknown policy became the default policy, and a stored one could be overwritten | A gate decided by other rules than the ones asked for |
| Fingerprints came from the caller | A changed dataset could keep its old one |
| A baseline could name a suite or dataset that did not exist, with a made-up hash | Nothing to compare with, and no sign of it |
| A suite without checks passed | A gate that measures nothing |
| A dataset evaluation was "completed" although cases had failed to run | Same |
| Evaluation, decision and report were stored one after the other, and a repeated request decided again | Half a decision after a crash, and two for one candidate |
| A release accepted a decision after its evidence, or the signing key of its replay, was no longer valid | Outdated evidence authorized a release |
| A release named capability snapshots that did not exist | Invented evidence |
| The command line had its own copy of the gate, and exited with 1 for every error | "Server down" looked like "agent worse" |
| Evaluating and gating needed the owner's key | The pipeline could delete everything |
| A campaign took the version of its suite for the version of its dataset, and ran without cases if that did not exist | A result about nothing |
| Studio showed only decisions that were made in Studio | A pipeline's refusal looked like "nothing evaluated" |
| Malformed suites and definitions answered 500 | A client retries what can never work |

## Architecture

- One function decides: `decideRelease`. Before, the HTTP route, the command line and Studio each put the steps together themselves.
- The client for pipelines holds no rules. It passes on what the server says.
- Studio shows what an application can read with its own key.

## Upgrade

Release older datasets that you still use, and approve new baselines. Until then the gate answers `NOT_COMPARABLE`, never `PASS`. Pipelines that treated exit code 1 as "any error" have to handle 2 and 3. [Changelog](../../CHANGELOG.md).

There is no new database table and no migration of stored records. The new fields are optional in records that already existed.

## Deployment

Nothing was merged, published or deployed. **Merging to `main` starts a Cloud Build**, as before. If the running server is older than Sprint 29, its database is migrated with the first request: back up first ([instructions](../operations/migration-and-recovery.md)). Neither was checked in production.

## Pending

The roadmap asks for a sample **repository** whose public CI is gated. The [sample project](../../examples/release-gate/README.md) has its own package and is copied and installed elsewhere before it runs, but it lives in this repository, and its gate runs in this repository's CI. A separate public repository needs the owner's approval. Until then nobody should call this an independent integration.

## Limits

- The sample agent is scripted, and its data is synthetic.
- The published `@reeprov/client` 0.1.0 beta was tested, and the version of this commit. The action is not in a marketplace.
- Tested in GitHub Actions and in plain shell on Linux, with Node 22.
- Who holds the ingest key can record made-up runs (D31). The gate judges what was recorded.
- Model-graded checks were not used.
- The security review was done by the author, not independently.

## Proposed next sprint

[Sprint 33](../ROADMAP.md#sprint-33-moody-blues-interoperability-qualification): a pinned Moody Blues release sends its three verdicts to a real server. Its gate now has the statuses and codes that this needs. It requires read access to a Moody Blues release. Sprints 30 and 31 stay optional for V1.
