# Changelog

All notable changes to Reeprov will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0-beta.1] - 2026-12-28

### Contracts
- The HTTP API, SDKs, schemas, key permissions, gate decisions, exit codes, host contract and archive are frozen as the candidate for 1.0. A test refuses a change that breaks a client. [What is promised](docs/architecture/api-stability.md), [HTTP API](docs/api-reference.md)

### Upgrade steps for this release
- **PostgreSQL** goes to schema 3 with the first request. Back up first, and stop servers of earlier releases: they refuse the newer schema. [Upgrade](docs/operations/migration-and-recovery.md)
- `POST /api/projects` with an id that exists answers 409 `project_exists`. It was 500.

- **JSON requests are limited to 32 MB.** A larger one gets 413. `REEPROV_MAX_REQUEST_MB` changes it.
- A browser page of another origin, also another port of the same host, can no longer change anything (403 `cross_origin_request`). Programs are not affected.
- Values nested more than 100 levels deep, and properties named `__proto__`, are refused with 400.

### Security
- **Replace your copy of `integrations/ci/reeprov-gate.mjs`, and the commit that your workflow pins.** Started through a path with a symbolic link in it, the old script did nothing and exited with 0, as if the release were allowed. Temporary directories on macOS are such paths.
- Found by an internal review, not an independent one: [security dossier](docs/security/security-dossier.md).
- Recorded addresses become links only if they are `http` or `https`. Studio is sent with a content security policy.
- Looking for secrets takes linear time. Chosen text could keep a server busy for seconds.
- `redis://:password@host` is redacted.
- The launcher warns about an owner's key that can be guessed.

### Performance
- A call that is added to a long run, and the reliability of one run among many, are read and stored in less than half the time. [Measurements](docs/operations/support-and-limits.md)
- The OpenTelemetry example for Node.js uses SDK 2.12. The older one had known vulnerabilities.
- The container image no longer holds development dependencies and the build cache.

### Added
- Projects can be imported: `reeprov project export` and `import`, `POST /api/project-imports`. The archive now holds everything, with checksums. Exports of version 1.0.0 cannot be imported. [Portability](docs/operations/project-portability.md)
- The server, Studio and command as one npm package, built by `npm run release:build`. **Not published.** It runs from any directory.
- `GET /api/contracts` answers project keys, with the API version and the routes that they open.
- [Developer guide](docs/developer-guide.md), whose commands CI runs as written.

### Fixed
- PostgreSQL refused text with U+0000 or half a character pair, so its record was lost. It is kept, with a mark.
- Dashboard routes answer damaged JSON and wrong types with 400, not 500, and no error names internals.
- PostgreSQL lost the canonical family of a recorded evaluation, and lists could come in another order than with files.
- A lineage that names no root run shows its real root.
- The scanner counted agents where it meant workflow stages with an evaluation.

### Upgrade steps for release gates
- **Datasets** stored earlier can gate again after `reeprov dataset release <id>@<version>`. They could change before, so nothing releases them automatically.
- **Baselines** approved earlier have no record of their evidence and answer `NOT_COMPARABLE`. Approve new ones.
- **Exit codes**: 2 now means "not decided", and 3 "no answer from the gate". An error used to exit with 1, like a regression.

### Moody Blues
- Qualified with the real producer, at a pinned commit: `npm run test:moody-blues`, and `examples/moody-blues` to copy. Reeprov still does not need it.
- After a gate had graded a run, `GET /api/runs/{id}/reliability` called the Moody Blues verdict `SERVER_DERIVED`. It is `EXTERNAL_ASSERTION`, before and after.
- Bundles that no Moody Blues could have written are refused (422): a replay relabelled as live, a violation finding for a check that is said to hold, calls whose status, fault or replay match contradict each other.
- When one case is a violation and another verdict is open, the gate now also gives the reason `EXTERNAL_VERDICT_OPEN`.

### Security
- Gate keys (`ree_gate_…`): a pipeline evaluates its own project and asks for a decision, and can change nothing that the decision is made from. It no longer needs the owner's key.
- A fingerprint of a dataset, suite or baseline that a caller sends is no longer trusted. The server computes it.
- Read-only keys (`ree_read_…`) and runner credentials (`ree_run_…`) for one project, with expiry and revocation. A runner or an application no longer needs the owner's access key.
- Replay and fork results can be signed with an Ed25519 key that stays on the runner. A runner credential must sign. Results without a signature, and all earlier ones, are shown as unsigned.
- A stored replay id cannot be reused for other content (409). It used to be overwritten.
- Locking a session holds on every server and after a restart.
- A key that is revoked while its request runs cannot store anything.
- An uploaded replay or fork is compared with the stored recording. One that names calls, state, output or an adapter that the recording does not have is refused (422). Before, a made-up "verified" replay was stored.
- `personal_local` trusts the network connection, not the `Host` header. A server started without the launcher on a public address no longer lets in remote callers who forge one. Requests from other sites in a local browser are refused.
- `DELETE /api/projects/{id}` requires `?confirmation=<project id>`. Without it the answer is 400 `confirmation_required`; with another value, 400 `confirmation_mismatch`.
- OTLP and import refuse a project-scoped key that is sent with another project's id (403). It used to be filed under the key's project.
- With file storage, a key revoked while runs arrive stays revoked.
- `headless_ci`: a spoofed `X-Forwarded-For` or `Host` header no longer grants access, `REEPROV_ACCESS_KEY` is honoured, and a public address without a key refuses every request.
- `personal_local` without a key refuses host names that resolve to loopback (DNS rebinding), and the launcher no longer takes `127.example.com` for loopback.
- Deleting a run removes its canonical evidence and its payloads. Deleting a project also removes its replays, comparisons, evaluations, baselines, gates, investigations and reports.
- PostgreSQL connections follow `sslmode`; remote hosts use TLS by default.

### Changed
- A released dataset version cannot change (409 `dataset_version_conflict`). A curated failure goes to a draft.
- A gate decision names the exact runs, suite, dataset and policy, each with a fingerprint. It stops authorizing a release when one of them changes. The same request again gives the first decision.
- Missing evidence is `INCONCLUSIVE`, never a pass and no longer a regression. Unfinished runs cannot be judged.
- A baseline needs a stored suite and finished runs. Over a dataset, it needs one run for each case.
- An unknown gate policy is a 404. It used to fall back to the default. A stored policy version cannot change.
- Regressions are found for each check inside a case, so a case that already failed can still regress. A failed check of severity `critical` is a critical failure.
- Pass rates are compared over checks that both sides have.
- `/api/experiments/*` and `reeprov experiment` are now `/api/evaluation-campaigns/*` and `reeprov campaign`. The old names still work, and are marked as deprecated.
- Malformed suites, definitions, datasets, baselines and releases answer 400 with every problem. They used to answer 500.
- A release needs a decision that still holds for the released run.
- One request is stored whole or not at all, on files and PostgreSQL: the run, its evidence, its payloads and its index.
- Events are canonical evidence as soon as they are acknowledged. Runs of agents that died stay visibly unfinished.
- Damaged evidence answers 409 `evidence_corrupted`. It used to read as an older or missing record.
- The first outcome of a run stays. A repeated completion is a duplicate.
- An identical call that is sent again without a `sequenceIndex` is a duplicate, not a conflict.
- PostgreSQL has schema versions. The upgrade is automatic and only adds. **Back up first and stop all earlier servers**: [instructions](docs/operations/migration-and-recovery.md).
- With PostgreSQL, servers no longer keep local copies of evidence.
- Run ids that differ only in case have different files. Files of earlier releases stay readable.
- `POST /api/traces/boundaries` reads every field in camelCase and snake_case. Contradictory names, unknown fields and a missing type are refused with a code. A boundary without input or outcome is stored as not replayable, with a warning.
- A replay that is refused before the host starts reports its reasons in `limitations` and no divergence.
- A replay self-check of a recording reports 0 executed steps: no host ran.
- `HostDependencies` has `streamModel`. A failed call throws `HostCallError`, live and in replay.
- A regression gate does not pass on a baseline that is revoked, superseded, altered, without its run, or of another project. Creating a baseline for a missing or foreign run is refused.
- An evaluation suite version cannot change once stored (409 `suite_version_conflict`). Save a new version instead.
- Comparing runs of two projects answers 409.
- Reusing an `event_id` with other content is rejected with `EVENT_ID_CONFLICT`; the first record stays.
- With `DATABASE_URL` set, a database outage is an error. It is no longer reported as "not found" or as a successful save.
- An experiment candidate must state its adapter and may contain only the specified mutations.
- The evidence panel labels a passing verdict that nobody observed as "asserted".

### Added
- [Release gate for CI](docs/integrations/ci-release-gate.md): a GitHub action and a single-file client in `integrations/ci`, and a sample project in `examples/release-gate`.
- `reason_codes` and `bindings` on gate decisions; `require_suite_pass` and `required_replay` in policies; `GET` and `POST /api/regressions/policies`.
- `GET` and `POST /api/evals/runs`: evaluate a run or a whole dataset without a gate.
- `reeprov gate --url`, `reeprov dataset show | release`, `reeprov credentials issue --role gate`.
- `npm run test:release-gate`: the sample project, installed on its own, is refused and accepted by a production server.
- `GET /api/runs/{id}/reliability`: the state of the evidence, evaluations, replays and gates, and who produced what, without recorded content.
- `reeprov runner-key`, `reeprov credentials` and `reeprov storage verify | gc | quarantine`.
- `npm run test:crash` kills real servers at chosen writes. `npm run test:two-servers` runs two servers on one database.
- [Replay contracts](docs/replay/host-contract.md) 1.0, `GET /api/contracts`, `GET /api/runs/{id}/replay-eligibility` and `reeprov host-describe`.
- Host replay and forks handle failed calls, retries, streams and interrupted runs. An adapter module can export `createCandidateDependencies()` for model calls that only a fork makes.
- Three example agents: `branching-recovery`, `streaming-interrupted` and `minimal-host-adapter`.
- `npm run test:replay`: three external agents through capture, replay, restoration, fork, evaluation and gate, without Studio, on files or PostgreSQL.
- `npm run fixtures:regenerate`. Test runs no longer write checked-in fixtures, and fail if one changes.
- `npm run test:connectivity`: every connection method that onboarding offers, from a clean install, against a production server. `npm run test:local-trust` probes local access from the network.
- `docs/capabilities.json` with [CAPABILITIES.md](docs/CAPABILITIES.md), the one statement of what is qualified; an architecture map, a debt list and a roadmap to V1.0.
- `npm run test:golden`: the whole lifecycle against a production server, on files or PostgreSQL. `npm run test:sdk` runs both SDK test suites.
- `GET /api/runs/{id}/canonical?content=inline` includes payloads above 4 KB.
- Moody Blues MCP proxy evidence: `POST /api/v1/traces` and `/api/ingest/import` accept `moody_blues.proxy_evidence.v1` bundles, the `moody_blues_proxy_oracle` evaluator reads their verdict, and the release gate enforces it (VIOLATION fails, INCONCLUSIVE needs review). `GET /api/integrations/{id}/blueprint?format=moody-blues-manifest` drafts a Moody Blues manifest. See `docs/integrations/moody-blues-mcp-proxy.md`.
- An eval definition can name its evaluator with `grader_config.evaluator_id`.
- Sprint 19 public-beta qualification branch: mandatory host experiment correlation, verification fingerprints and scope limitations, official Node OTLP/HTTP exporter example and test.

### Fixed
- Replay keeps the first divergence, also when the agent catches the error and goes on.
- The self-check no longer reports a divergence for runs whose boundaries carry no step id.
- A tool override in a fork uses up the recorded call, so the calls after it still match.
- A redacted response no longer counts as fully verified.
- Onboarding shows scripts that work when pasted into an empty directory, with the published SDKs.
- The canonical run keeps the error text of a failed tool, every tool call, and every handoff. A model call that reported its start and its end counts once.
- OTLP and framework telemetry never creates an execution boundary, and tool and model calls known only from events are no longer labelled replayable.
- Boundaries from the published Python SDK are accepted when a field is unset.
- An OTLP request with more than 1,000 spans reports the spans it did not store.
- A failed execution imported from a file is stored as failed. Importing a run artifact restores its tools and models.
- Malformed JSON sent to an ingest route answers 400 instead of 500, so clients stop retrying it.
- Host replay and fork with `--server` work for runs with payloads above 4 KB.
- With PostgreSQL, payloads above 4 KB are stored in the database. Earlier releases left them on the server's disk; those are still read from there.
- Events from the published Python SDK (0.1.0b1) are accepted. It sends unset fields as null.
- A run has one terminal status in every view. Failed evaluations lower it everywhere.
- Artifact import reports events it could not store, and answers 409 for a run id of another project.
- PostgreSQL keeps agent identity, parent event and event order, and scores of 100 and above.
- Runs whose ids differ only in punctuation no longer share a file. A damaged run index is rebuilt.
- `reeprov` works from any directory; `npm run db:migrate` and the seed scripts start again.
- The run page counts failed tool calls as tool calls.
- Demo investigation comparison now uses the failure run as baseline so seed references resolve.

### Added
- Sprint P2 research testbed (`research/swarmguard-testbed/`): reusable multi-agent harness, two experimental domains, honest live/offline/mocked LLM modes, fault injection, and detector vs evaluator isolation. SwarmGuard is not implemented.
- `CaptureSession.recordArtifact` so experimental runs can persist canonical artifact references.
- Independently sealed evaluation packs (`REEPROV_P3_SEALED_EVALUATION_PATH`) for operator-held cases after in-tree held-out labels were published in PR #27.

### Fixed
- Sprint P3 scientific-integrity correction (`p3.benchmark.v1.1`, evaluation v2): `se-d02` injected a true validation-success claim; provenance (stale/cross-run) was labeled contradicted; rumor-only intern causation was labeled contradicted; skipped-validation mapping claims ignored artifact evidence; primary accuracy/recall omitted missing predictions. See `docs/research/p3-oracle-audit.md`. Frozen baselines are unchanged.

### Earlier candidate notes (2026-10-27)

External replay, checkpoint integrity and SDK contract (Sprints 12–13).

> [!IMPORTANT]
> SDK behavior changes: every ingest call returns an acknowledgement (`ok` is false if any record was not confirmed); boundaries carry client-assigned ids and sequences; `checkpointSaved` / `checkpoint_saved` now records a non-restorable observation. Use `registerCheckpoint` / `register_checkpoint` for restorable checkpoints.

### Added
- Restorable-checkpoint registration (state snapshot, canonical hash, boundary cursor, resume adapter identity) separate from checkpoint observation; restorability is advertised only after a compatible host resume is verified.
- Developer-side `reeprov host-replay` and `reeprov host-fork`: re-execute an agent's own host code offline against recorded evidence, and resume from a registered checkpoint with controlled mutations. Results upload to Studio; the server never executes agent code.
- `ReeprovHostAdapter` contract and `createCapturingDependencies` in `@reeprov/client`.
- Per-run capture policy (`STRUCTURE_ONLY`, `SAFE_CONTENT`, `FULL_CONTENT`) selectable at run start.
- Evidence-gated improvement claim on `POST /api/runs/compare`; fork-aware comparison.
- Studio execution states (LIVE, RECORDED, FORKED, REPLAYED, PARTIALLY VERIFIED, UNSUPPORTED) and a Replays tab.
- Reference incident-triage agent and domain eval suite in `examples/external-agents/incident-triage`.

### Fixed
- Concurrent ingestion lost records; retries duplicated boundaries; a reused boundary id overwrote different content. Ingestion now reports per-record outcomes and serializes writes per run.
- Trace-event persistence failures were reported as accepted.
- A fork without a host adapter returned fabricated output.
- Studio could not be unlocked in `personal_local` mode with `REEPROV_ACCESS_KEY` set.
- Patched the resolved Next.js and Zod versions and repaired the Linux npm lockfile for Docker builds.
- Made replay input verification distinguish exact from redacted evidence; strict replay rejects unverifiable and partially replayable runs.
- Applied capture redaction to sidecars, HTTP trace records, fork artifacts, and pre-persistence validation.
- Preserved distinct boundary records from the published SDK and detected rejected records in the SDK source.
- Made missing evaluation evidence fail closed and marked incomplete live results in Studio.
- Clarified that SDK checkpoint events are not restorable checkpoints. A full external replay and fork remains unverified.
- Added mobile navigation and corrected the connection wizard's SDK examples.

Limitations: Python host replay is unsupported; replay network blocking is application-level, not OS isolation.

## [0.1.0-beta.1] - 2026-10-15

Initial open-source public beta release of Reeprov (formerly AgentPulse).

> [!NOTE]
> Reeprov is in active public beta. APIs and data formats may evolve prior to 1.0.0.

### Added

#### Core Capabilities
- **Capture:** Replay-grade boundary capture engine with content-addressed deduplication, non-fatal failure isolation, and server-side secret scrubbing covering 8 credential families.
- **Offline Replay:** Deterministic boundary substitution verifying input hashes and sequence consistency without live model or tool dependencies.
- **Forking:** "Fork from Here" lineage trees allowing execution branches from intermediate steps and boundary states.
- **Comparison:** Side-by-side execution diffing, first-causal-divergence point detection, token consumption variance, and semantic trajectory alignment.
- **Context & Memory Diagnostics:** Provenance tracking for model inputs, context window ablation modeling, and memory lifecycle analysis.
- **Evaluations:** Configurable evaluation suites, dataset import/export, and automated model benchmarks.
- **Regressions:** Golden baseline management, policy and output drift detection, and pre-merge CI release gates.

#### User Interfaces & Tooling
- **Reeprov Studio:** Next.js local-first dashboard with project-scoped views for Runs, Compare, Evals, Regressions, and Privacy Settings.
- **`reeprov` CLI:** Command-line executable for data path inspection, project listing, demo initialization, offline replay, and regression checks (`npm run reeprov`). Backward-compatible `pulse` command preserved.
- **Brand Migration Utility:** Built-in `reeprov migrate-brand` for safely copying data from legacy `~/.agentpulse` to `~/.reeprov` with automatic backups.
- **Demo Project:** Instant zero-config demo (`demo-support-agent`) with pre-seeded baseline, drifted failure run, and regression report.

#### Client SDKs
- **TypeScript Client (`@reeprov/client`):** Standalone zero-runtime-dependency HTTP client supporting `startRun`, `emitTraceEvent`, `completeRun`, `failRun`, and boundary capture helpers (`captureModelCall`, `captureToolCall`, `captureCheckpoint`). Includes bounded timeouts, 401/403 fast-fail, and legacy `AgentPulseClient` export alias.
- **Python Client (`reeprov-client`):** Pure Python stdlib HTTP client with zero third-party dependencies supporting identical run lifecycle and boundary capture semantics, with legacy `agentpulse_client` import wrapper.

#### Architecture & Security
- **Operating Modes:** Support for `PERSONAL_LOCAL` (zero-auth loopback binding), `PRIVATE_SELF_HOSTED` (mandatory HttpOnly session cookie auth), and `HEADLESS_CI` (API/CLI credential gates).
- **Dual Persistence:** Zero-dependency file-based storage (`~/.reeprov/`) for local development, with optional PostgreSQL storage for multi-container deployments.
- **Project-Scoped Security:** Ingest keys (`ree_live_...` and legacy `ap_live_...`) limited strictly to trace ingestion for their specific project.
- **Documentation & Guidelines:** Comprehensive architecture specifications, contributor guide, security disclosure policy, migration guide, and community code of conduct.
