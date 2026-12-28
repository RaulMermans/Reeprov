# Sprint 26 acceptance

What was run, where, and what it showed. "Local" is a Linux container with Node 22, Python 3.13 and PostgreSQL 16. Hosted CI passed on `18d491b`, in [pull request 63](https://github.com/RaulMermans/Reeprov/pull/63): the default gate, data integrity and golden lifecycle on both stores, three agents, SDKs, browser, and both container images.

## Commands and results

| Check | Command | Local result |
| --- | --- | --- |
| Starting commit | `npm ci && npm run ci` at `49249ce` | Pass: 2,232 tests, 1 skipped |
| Default gate: audits, types, lint, tests, build | `npm run ci` | Pass: 2,277 tests, 20 skipped (19 need PostgreSQL, 1 needs Python framework packages) |
| Whole suite with PostgreSQL present | `REEPROV_TEST_DATABASE_URL=… npx vitest run`, in three shards | Pass: 2,296 tests, 1 skipped |
| Data integrity, both stores | `npx vitest run tests/s26 tests/s19/postgres.test.ts lib/core/fork` with PostgreSQL | Pass: 91 tests |
| Golden lifecycle, files | `npm run test:golden` | 14 of 14 ([record](s26-golden-lifecycle-file.json)) |
| Golden lifecycle, PostgreSQL | `GOLDEN_DATABASE_URL=… npm run test:golden` | 14 of 14 ([record](s26-golden-lifecycle-postgres.json)) |
| Three agents: Python, TypeScript, REST | `npm run test:qualify` | Pass |
| SDK suites | `npm run test:sdk` | TypeScript 4, Python 12, all pass |
| Browser acceptance | Playwright 1.57 | 12 pass, 1 skipped: the hosted demo needs a public URL |
| LangGraph, OpenAI Agents, Python OTLP over HTTP | Their tests, with the packages installed by hand | 3 pass. Run before the last storage fix, and skipped in CI |
| Container | `docker build .`, then requests with and without the key | Built; 200 with the key, 401 without. The base image was Node 22 on Alpine with `apk` stubbed, because the Alpine mirror was not reachable, so `libc6-compat` was missing |
| Private paths, old names | `npm run audit:paths`, `npm run audit:rename` | Pass |

Not run: Windows, macOS, a managed PostgreSQL provider, more than one server on a database, a live model, a real Moody Blues release, a public deployment.

## Golden lifecycle

`scripts/qualify-golden-lifecycle.mjs` starts a production server and the [incident-triage agent](../../examples/external-agents/incident-triage/README.md) as separate processes. The agent makes deterministic decisions; one of its tool results exceeds 4 KB, so payload storage and transfer are exercised.

| Stage | What is shown |
| --- | --- |
| Connect | Two projects with their own keys. A missing key and the other project's key are refused |
| Capture | One success, one wrong decision, one crash |
| Observe | Boundaries and checkpoints in order |
| Diagnose | An investigation with a hypothesis. A caller who declares it verified is refused |
| Reproduce | Host replay matches the recording and repeats no side effect |
| Experiment | A fork from the checkpoint with only the fix changed |
| Verify | Refused before comparison and evaluation exist, and derived by the server afterwards |
| Prevent regression | The fixed run becomes the baseline and passes; a new run with the old policy is rejected |
| Survive | The server is killed. With PostgreSQL its disk is deleted too. Evidence, investigation and gate are unchanged |
| Isolate | Deleting the project removes its evidence and leaves the other project |

It does not show that the agent told the truth, that a model would behave the same, or that the fix works outside this case.

On the starting commit, the script stops at host replay: payloads above 4 KB do not reach the runner. With small payloads it stopped at the last step, because deletion left evidence behind.

## Release qualification matrix

Written for Sprint 35. "Now" is the state after Sprint 33. **The results of Sprint 35 are in [its acceptance](S35-acceptance.md).**

| Area | Required for V1.0 | Now |
| --- | --- | --- |
| Default gate | `npm run ci`, hosted | Hosted pass |
| Data integrity | Files and PostgreSQL, hosted | Hosted pass |
| Crash at any write | No acknowledged evidence lost | Tested points pass on both stores: [Sprint 29](S29-acceptance.md#crash-campaign) |
| Signed results and scoped keys | Every refusal tested, both stores | Pass: [Sprint 29](S29-acceptance.md) |
| Release gate in CI | A regressed agent blocked, a fixed one accepted, no owner key in the pipeline | Hosted pass with the sample in this repository: [Sprint 32](S32-acceptance.md). A separate public sample repository is pending |
| Two servers, one database | Tested, or documented as unsupported | Two servers pass: [Sprint 29](S29-acceptance.md#two-servers) |
| Golden lifecycle | Both stores, hosted | Hosted pass |
| Connection methods | Each offered method from a clean install | Hosted pass: [Sprint 27](S27-acceptance.md) |
| Replay | Three reference agents, both stores | Hosted pass: [Sprint 28](S28-acceptance.md) |
| Moody Blues | A pinned release, three verdicts | Three genuine verdicts from a pinned source snapshot, both stores: [Sprint 33](S33-acceptance.md). There is no release to test |
| Browser | Chromium, hosted | Hosted pass |
| Container | Built from the Dockerfile unchanged, upgraded from 0.2 on an existing volume | Hosted build and start pass; no upgrade test |
| Backup and restore | Both stores, on the release candidate | Hosted pass, also across the upgrade from Sprint 28. Not on a release candidate |
| Registry packages | Installed from npm and PyPI | Hosted pass for the 0.1.0 betas. The current versions are not published |
| Operating systems | Linux and macOS | Linux; macOS for connectivity and storage |
| Security review | Independent of the author | Not done |
| Debt | Nothing marked "Blocks V1" | One entry: D21, which needs approval to publish |
