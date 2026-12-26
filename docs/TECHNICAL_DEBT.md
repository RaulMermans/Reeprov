# Technical debt

What Sprints 26 to 28 found and did not fix. Fixed defects are in the reports of [Sprint 26](sprints/S26-v1-foundation.md), [Sprint 27](sprints/S27-universal-connectivity.md), which closed D10, D15, D17 and D18, and [Sprint 28](sprints/S28-replay-and-checkpoints.md), which closed D8, D19 and D24. A row leaves this list when a test proves it closed.

**Blocks V1** means that V1.0 cannot ship with it.

| Id | Debt | Consequence | Blocks V1 | Planned |
| --- | --- | --- | --- | --- |
| D1 | Each run is stored twice: `RunRecord` with events, and the canonical `RunArtifact`. Two writes, no common transaction | An interrupted request can leave one ahead of the other until the client repeats it | Yes | S29 |
| D2 | A host replay or fork result is what the runner on the developer's machine reports | The server refuses what contradicts the recording. A consistent result can still be invented by someone who has the recording | Must be stated, or solved by signing | S29 |
| D3 | Run, project, report, workflow and diagnostic stores have separate file and PostgreSQL code | The two can drift apart. Shared tests cover runs and projects only | No | S29 |
| D4 | Payloads can be left behind: when the process dies between deleting a run's files and its payloads, or when a boundary with a large payload is rejected | Unreachable data stays on disk | Yes, for deletion promises | S29 |
| D5 | A canonical run file that cannot be parsed reads as "no canonical run" | Damage looks like an older run instead of an error | Yes | S29 |
| D6 | Oversized files: `scripts/pulse-cli.ts` (1,900 lines), `lib/core/capture/sdk.ts` (1,600), `components/proof-layer/VisualExecutionCanvas.tsx` (1,400) | Slow to change safely | No | When next changed |
| D7 | "Experiment" means both the investigation workflow and the batch runner | Two APIs and two stores under one name | Yes: name them apart before the API is frozen | S32 |
| D9 | `lib/visualGraph/replay.ts` is timeline playback | Misleading name | No | S30 |
| D11 | An evaluation dataset can change within a version; suites cannot | Two evaluations of "the same" dataset may differ | Yes | S32 |
| D12 | With PostgreSQL, servers keep local copies that a deletion on another server does not remove. More than one server was never tested | Deleted evidence can stay on a disk | Yes, or support one server only | S29 |
| D13 | Project export has no import, and leaves out payloads above 4 KB | An export is not a backup | No | S34 |
| D14 | Fifteen PostgreSQL child tables are written and never read | Extra writes and a wider schema | No | S29 |
| D16 | Run ids that differ only in case share a file name on a case-insensitive file system. Reads refuse the wrong record, but a write replaces it | Lost run on a default macOS disk | Yes | S29 |
| D20 | One access key for the whole deployment | No user accounts, no per-user audit | No: V1 is single-owner | After V1 |
| D21 | npm and PyPI carry only the 0.1.0 beta SDKs | `npm install @reeprov/client` lacks checkpoints, replay and forks | Yes: needs approval to publish | S34 |
| D22 | The canonical run takes up events when the run ends. Until then it holds boundaries only | An agent that dies without a last word leaves events in the run record and not in the canonical one | Yes | S29 |
| D23 | The 0.1.0 SDKs send boundaries without an id | A retry after a lost answer can store one boundary twice. The repository version sends ids | No: solved by publishing | S34 |
| D25 | Dashboard routes answer malformed JSON with 500. Ingest routes answer 400 | Misleading status for API users | No | S34 |
| D26 | Reading evidence over the API needs the dashboard access key, which can also change and delete data | A headless reader holds more rights than it needs | No: V1 is single-owner | S29 |
| D27 | `POST /api/runs/{id}/replays` and `/forks` need the same key, so the runner on a developer's machine holds it too | Same as D26, on more machines | No: V1 is single-owner | S29, with signing |
| D28 | `eslint.config.mjs` ignores every `.ts` and `.tsx` file | A green lint says nothing about TypeScript, only the type check does | No | S34 |
