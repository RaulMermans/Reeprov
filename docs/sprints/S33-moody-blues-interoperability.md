# Sprint 33: Moody Blues interoperability

**Verdict:** `SPRINT_33_MOODY_BLUES_INTEROPERABILITY_QUALIFIED` for a **source snapshot** of Moody Blues, on condition that the hosted `moody-blues` job passes on the last commit of the pull request. There is no Moody Blues release, so nothing is said about one.

Started from `01feec2` on `main`, the merge of Sprint 32, whose 16 checks had passed before the merge. Evidence and matrices: [acceptance](../testing/S33-acceptance.md).

## Summary

The real Moody Blues now runs in Reeprov's CI. Its proxy puts faults between a scripted agent and a real MCP server, its oracle grades the session, its own commands export and push the bundle, and a production Reeprov decides about the release: exit code 0, 1 or 2 for `PASS`, `VIOLATION` and `INCONCLUSIVE`. No bundle in that test was written or edited by hand, except those that have to be refused. [Guide](../integrations/moody-blues-mcp-proxy.md), [contract](../integrations/moody-blues-contract.md), [example](../../examples/moody-blues/README.md).

## Producer

| | |
| --- | --- |
| Repository | `RaulMermans/moody-blues`, public |
| Commit | `516b63339f37c6d4403e3036e91dab183af34aa8` |
| Version in its `pyproject.toml` | 0.1.0 |
| Release | None: no tag, not on PyPI. The npm package `moody-blues` is something else |
| Evidence contract | `moody_blues.proxy_evidence.v1` |
| Installed from | Its own `uv.lock`, in a separate environment |

[`producer.json`](../../examples/moody-blues/producer.json) holds the pin. The test fetches exactly that commit and fails if the commit, the version or the release status differs, or if git, uv or the repository is missing. It never skips. Moody Blues was not changed.

## Defects found and fixed

All in Reeprov, each with a test in `lib/integrations/moody-blues/__tests__`.

| Defect | Effect |
| --- | --- |
| After a gate had graded a run, its Moody Blues verdict was shown as `SERVER_DERIVED` | Somebody else's assertion looked like Reeprov's own finding |
| A replay could be sent as a live session | The gate's reader would not know that a recording answered |
| A finding could report a violation of a check that was said to hold | A `PASS` that contradicts itself was accepted |
| Calls could contradict themselves | An edited bundle was accepted that Moody Blues could never have written |
| With one violation, an open verdict of another case was named only as missing evidence | Fixing the violation would not have released it, and the reason did not say why |
| The guide described partial storage, an owner without keys and a baseline without evidence | Nobody could have followed it since Sprint 29 |

## Architecture

- No new engine and no new gate. Bundles enter through the existing ingest, and `decideRelease` decides.
- Reeprov does not depend on Moody Blues: nothing of it is imported or installed outside the one CI job. Moody Blues grades and exports with no Reeprov running.
- No new table and no migration.

## Pending

- **A Moody Blues release** (D36). It is up to its owner. After it, `producer.json` names the tag, and the same test runs. Only then may anyone say "works with Moody Blues 0.1.0".
- D21, publishing the SDKs, still blocks V1. [Debt list](../TECHNICAL_DEBT.md).

## Limits

- The agent and the MCP server are scripted and synthetic. No model took part, and the results say nothing about one.
- Three of the six kinds of fault were used: phantom failure, phantom success and prompt injection. They reach all three checks of the oracle.
- Only the stdio transport of the proxy was used, on Linux with Python 3.12.
- A verdict is unsigned, and a bundle does not name the revision that wrote it. Here the CI job established the revision from git. That is this project's evidence, not the bundle's.
- Whoever holds the ingest key can send a made-up bundle that is consistent with itself.
- The security review was done by the author, not independently.

## Deployment

This sprint merged, published and deployed nothing. **Merging to `main` starts a Cloud Build.**

## Proposed next sprint

[Sprint 34](../ROADMAP.md#sprint-34-external-developer-experience-and-distribution): what a stranger needs. Publishing the SDKs (D21, D23) and a public sample repository (D35) each need approval; import for exports (D13), malformed JSON on dashboard routes (D25) and an upgrade guide do not. Sprints 30 and 31 stay optional for V1.
