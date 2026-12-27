# Technical debt

What Sprints 26 to 29 found and did not fix. Fixed defects are in the reports of [Sprint 26](sprints/S26-v1-foundation.md), [Sprint 27](sprints/S27-universal-connectivity.md), which closed D10, D15, D17 and D18, [Sprint 28](sprints/S28-replay-and-checkpoints.md), which closed D8, D19 and D24, and [Sprint 29](sprints/S29-evidence-integrity.md#debt), which closed D1 to D5, D12, D14, D16, D22, D26 and D27. A row leaves this list when a test proves it closed.

**Blocks V1** means that V1.0 cannot ship with it.

| Id | Debt | Consequence | Blocks V1 | Planned |
| --- | --- | --- | --- | --- |
| D6 | Oversized files: `scripts/pulse-cli.ts` (1,900 lines), `lib/core/capture/sdk.ts` (1,600), `components/proof-layer/VisualExecutionCanvas.tsx` (1,400) | Slow to change safely | No | When next changed |
| D9 | `lib/visualGraph/replay.ts` is timeline playback | Misleading name | No | S30 |
| D13 | Project export has no import, and leaves out payloads above 4 KB | An export is not a backup | No | S34 |
| D20 | One access key for the whole deployment | No user accounts, no per-user audit | No: V1 is single-owner | After V1 |
| D21 | npm and PyPI carry only the 0.1.0 beta SDKs | `npm install @reeprov/client` lacks checkpoints, replay and forks | Yes: needs approval to publish | S34 |
| D23 | The 0.1.0 SDKs send boundaries without an id | A retry after a lost answer can store one boundary twice. The repository version sends ids | No: solved by publishing | S34 |
| D25 | Dashboard routes answer malformed JSON with 500. Ingest, evaluation and gate routes answer 400 | Misleading status for API users | No | S34 |
| D28 | `eslint.config.mjs` ignores every `.ts` and `.tsx` file | A green lint says nothing about TypeScript, only the type check does | No | S34 |
| D29 | Each run is still stored in two shapes, `RunRecord` and `RunArtifact`, now in one transaction | More storage and code, no inconsistency | No | After V1 |
| D30 | Fifteen PostgreSQL child tables are no longer written or read, and stay for databases of earlier releases | Old rows of kept runs take space. Deleting a run deletes them | No | After V1, with a tested destructive migration |
| D31 | Capture is not signed. The ingest key says which project sent a record, not which process | Someone with an ingest key can write made-up runs to that project | No: stated in the trust model | After V1 |
| D32 | A large run is read and written whole with every request | Slower with many calls. Not measured | No | S30 |
| D33 | Managed PostgreSQL, connection poolers and replicas were not tested | Advisory locks need transactions on one connection; poolers in statement mode break them | No: state it | S35 |
| D34 | Ids of suites, datasets and policies are unique on a server, not in a project | Two projects on one server cannot both have `checks@1` | No: documented, and refused with 409 | After V1 |
| D35 | The sample whose CI is gated lives in this repository | No independent project shows it yet | No for the function. The roadmap asks for a public sample: needs approval to create it | S34 |
| D36 | Moody Blues has no release. Its qualification pins a commit | Nobody can say "works with Moody Blues 0.1.0" | Only that sentence. The release is up to its owner | With its first release |
