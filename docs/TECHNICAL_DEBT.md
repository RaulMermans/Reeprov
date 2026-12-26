# Technical debt

What Sprint 26 found and did not fix. Fixed defects are in the [Sprint 26 report](sprints/S26-v1-foundation.md). A row leaves this list when a test proves it closed.

**Blocks V1** means that V1.0 cannot ship with it.

| Id | Debt | Consequence | Blocks V1 | Planned |
| --- | --- | --- | --- | --- |
| D1 | Each run is stored twice: `RunRecord` with events, and the canonical `RunArtifact`. Two writes, no common transaction | An interrupted request can leave one ahead of the other until the client repeats it | Yes | S29 |
| D2 | A host replay or fork result is what the runner on the developer's machine reports | "Verified" proves consistency with the recording, not that the runner was honest | Must be stated, or solved by signing | S29 |
| D3 | Run, project, report, workflow and diagnostic stores have separate file and PostgreSQL code | The two can drift apart. Shared tests cover runs and projects only | No | S29 |
| D4 | Payloads can be left behind: when the process dies between deleting a run's files and its payloads, or when a boundary with a large payload is rejected | Unreachable data stays on disk | Yes, for deletion promises | S29 |
| D5 | A canonical run file that cannot be parsed reads as "no canonical run" | Damage looks like an older run instead of an error | Yes | S29 |
| D6 | Oversized files: `scripts/pulse-cli.ts` (1,900 lines), `lib/core/capture/sdk.ts` (1,600), `components/proof-layer/VisualExecutionCanvas.tsx` (1,400) | Slow to change safely | No | When next changed |
| D7 | "Experiment" means both the investigation workflow and the batch runner | Two APIs and two stores under one name | Yes: name them apart before the API is frozen | S32 |
| D8 | `lib/core/capture/replayHarness.ts` predates `lib/core/replay`; only tests use it | Two replay implementations | No | S28 |
| D9 | `lib/visualGraph/replay.ts` is timeline playback | Misleading name | No | S30 |
| D10 | `requireIngestKey()` has no production caller | Dead code with its own tests | No | S27 |
| D11 | An evaluation dataset can change within a version; suites cannot | Two evaluations of "the same" dataset may differ | Yes | S32 |
| D12 | With PostgreSQL, servers keep local copies that a deletion on another server does not remove. More than one server was never tested | Deleted evidence can stay on a disk | Yes, or support one server only | S29 |
| D13 | Project export has no import, and leaves out payloads above 4 KB | An export is not a backup | No | S34 |
| D14 | Fifteen PostgreSQL child tables are written and never read | Extra writes and a wider schema | No | S29 |
| D15 | `personal_local` started with plain `next start` on a public address cannot see that address | Without `REEPROV_HOST`, a forged `Host` header is accepted there. The launcher refuses this setup | Yes | S27 |
| D16 | Run ids that differ only in case share a file name on a case-insensitive file system. Reads refuse the wrong record, but a write replaces it | Lost run on a default macOS disk | Yes | S29 |
| D17 | `DELETE /api/projects/{id}` without `confirmation` counts as confirmed | An accidental call deletes a project | Yes | S27 |
| D18 | LangGraph, OpenAI Agents and the Python OTLP exporter are tested only where their packages are installed | Hosted CI does not notice when they break | Yes, for what V1 names as supported | S27 |
| D19 | Two tests rewrite the golden fixtures that other tests read | Test order can matter, and a test run dirties the checkout | No | S28 |
| D20 | One access key for the whole deployment | No user accounts, no per-user audit | No: V1 is single-owner | After V1 |
| D21 | npm and PyPI carry only the 0.1.0 beta SDKs | `npm install @reeprov/client` lacks checkpoints, replay and forks | Yes: needs approval to publish | S34 |
