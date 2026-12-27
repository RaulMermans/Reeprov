# Technical debt

What Sprints 26 to 35 found and did not fix. Fixed defects are in the reports of [Sprint 26](sprints/S26-v1-foundation.md), [Sprint 27](sprints/S27-universal-connectivity.md), which closed D10, D15, D17 and D18, [Sprint 28](sprints/S28-replay-and-checkpoints.md), which closed D8, D19 and D24, [Sprint 29](sprints/S29-evidence-integrity.md#debt), which closed D1 to D5, D12, D14, D16, D22, D26 and D27, and [Sprint 34](sprints/S34-distribution-and-adoption.md), which closed D13 and D25. [Sprint 35](sprints/S35-v1-qualification.md) measured D32, D33, D38 and D39 and closed parts of them. A row leaves this list when a test proves it closed.

**Blocks V1** means that V1.0 cannot ship with it.

| Id | Debt | Consequence | Blocks V1 | Planned |
| --- | --- | --- | --- | --- |
| D6 | Oversized files: `scripts/pulse-cli.ts` (1,900 lines), `lib/core/capture/sdk.ts` (1,600), `components/proof-layer/VisualExecutionCanvas.tsx` (1,400) | Slow to change safely | No | When next changed |
| D9 | `lib/visualGraph/replay.ts` is timeline playback | Misleading name | No | S30 |
| D20 | One access key for the whole deployment | No user accounts, no per-user audit | No: V1 is single-owner | After V1 |
| D21 | npm and PyPI carry only the 0.1.0 beta SDKs, and no server package. The new ones are built, and tested on Linux, macOS and Windows, from the packed files | `npm install @reeprov/client` lacks checkpoints, replay and forks | **Yes**: needs approval to [publish](releases/publication-checklist.md), and then the check of what the registries serve | Waits for the owner |
| D23 | The 0.1.0 SDKs send boundaries without an id | A retry after a lost answer can store one boundary twice. The repository version sends ids | No: solved by publishing | With D21 |
| D28 | Lint now covers TypeScript, with no errors. 132 warnings are left: `any` in older code, and React compiler rules in older Studio components | The number may only fall: `npm run lint` fails above it | No | When a file is next changed |
| D29 | Each run is still stored in two shapes, `RunRecord` and `RunArtifact`, now in one transaction | More storage and code, no inconsistency | No | After V1 |
| D30 | Fifteen PostgreSQL child tables are no longer written or read, and stay for databases of earlier releases | Old rows of kept runs take space. Deleting a run deletes them | No | After V1, with a tested destructive migration |
| D31 | Capture is not signed. The ingest key says which project sent a record, not which process | Someone with an ingest key can write made-up runs to that project | No: stated in the trust model | After V1 |
| D32 | A run is stored, read and written as one record, so each call costs more than the one before: 0.4 to 0.5 s at 3,000 calls | Very long runs get slow. [Measured](operations/support-and-limits.md#measured) | No: documented | After V1, with D29 |
| D33 | Managed PostgreSQL and replicas were not tested. PgBouncer was, by hand | Unknown behaviour there. PgBouncer in transaction mode needs [one setting](operations/support-and-limits.md#recommended-setups) | No: documented | When somebody needs it |
| D34 | Ids of suites, datasets and policies are unique on a server, not in a project | Two projects on one server cannot both have `checks@1` | No: documented, and refused with 409 | After V1 |
| D35 | The sample whose CI is gated lives in this repository. It is packed, checks itself, and has a workflow for a repository of its own | No independent project shows it yet | No for the function. The public repository needs approval, and `reeprov` on npm | Waits for the owner |
| D36 | Moody Blues has no release. Its qualification pins a commit | Nobody can say "works with Moody Blues 0.1.0" | Only that sentence. The release is up to its owner | With its first release |
| D37 | No outside developer has used Reeprov from the documentation alone | Nobody knows where strangers get stuck | **Yes**: the roadmap asks for three | [Protocol](testing/external-adoption-protocol.md), waits for participants |
| D38 | Installing the server takes about 450 MB, most of it Next.js and its compilers | Slow first download. The image takes 791 MB unpacked, also without its development packages. 0.1.0-beta.1 took 236 MB, without the command | No | If testers complain |
| D39 | Export and import hold the whole archive in memory, and hosts limit a request | [Measured](operations/support-and-limits.md#measured): 18 MB need about 240 MB more. A very large project needs a server of its own to import, or a backup instead | No: documented | After V1 |
| D40 | Nobody but its authors has reviewed the security | A mistake that the authors do not see stays | **Yes** | [Brief for a reviewer](security/security-dossier.md#independent-review), waits for a person |
| D41 | Files serialize all writes of a server | Slow beyond about 10 agents at once | No: use PostgreSQL | After V1 |
