# Capabilities

<!-- Generated from capabilities.json by scripts/render-capabilities.mjs. Edit the JSON, not this file. -->

This is the only place that states how mature a capability is. Its source is [capabilities.json](capabilities.json); `tests/s26/capabilities.test.ts` checks it against the repository.

## Classes

| Class | Meaning | Count |
| --- | --- | --- |
| QUALIFIED | Tests drive the real product path, run in hosted CI, and cover failure cases | 27 |
| PARTIALLY_QUALIFIED | Tests drive the real path, but a stated part of it is untested | 7 |
| IMPLEMENTED_UNVERIFIED | The code exists; nothing proves the whole path | 3 |
| EXPERIMENTAL | Usable, may change, not to be relied on | 3 |
| PLANNED | Not implemented | 1 |
| UNSUPPORTED | Not implemented and not promised | 5 |
| DEPRECATED | Works, will be removed | 1 |

Where the evidence runs:

- `ci`: hosted CI on every pull request
- `local`: run by hand; hosted CI does not repeat it

## What a class does not say

- **Observing a trace is not replaying it.** OTLP spans and framework callbacks carry no recorded boundary to substitute.
- **An SDK that installs is not an integration that works.** Only the methods listed here with evidence were exercised.
- **Seeing a checkpoint is not restoring it.** Restoring needs registered state and a host that resumed from it.
- **An accepted request is not stored evidence.** The answer counts every record as accepted, duplicate or rejected. Read it.
- **A finished evaluation is not a successful task.** It says that the graders ran.
- **A finished experiment is not an improvement.** That needs replay, comparison and evaluation evidence for the same runs.
- **Consistent evidence is not authentic evidence.** Hashes show that a record did not change after it arrived. A signature shows which key signed a result. Neither shows that it is true.
- **An external verdict is not an independent verification.** A Moody Blues verdict stays asserted, also when its bundle is consistent.
- **A local pass is not a hosted pass.** The tables say where each piece of evidence runs.

## Connect and capture

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| REST capture (`capture-rest`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [connectIngest.route.test.ts](../tests/s15/connectIngest.route.test.ts), [ingestionConvergence.test.ts](../tests/s26/ingestionConvergence.test.ts), [qualify-three-agents.mjs](../scripts/qualify-three-agents.mjs), [boundaryContract.test.ts](../tests/s28/boundaryContract.test.ts) | ci | Order and content are what the client sends. Reeprov checks consistency, not truth. camelCase and snake_case mean the same; an unknown or contradictory field is refused. |
| TypeScript SDK capture (`capture-typescript`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [client.test.ts](../packages/client-typescript/tests/client.test.ts), [qualify-three-agents.mjs](../scripts/qualify-three-agents.mjs), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs) | ci | npm has 0.1.0-beta.1: capture only. The version in this repository adds acknowledgements, handoffs and registered checkpoints. After a lost answer, 0.1.0 can store one boundary twice. |
| Python SDK capture (`capture-python`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [test_client.py](../packages/client-python/tests/test_client.py), [qualify-three-agents.mjs](../scripts/qualify-three-agents.mjs), [ingestionConvergence.test.ts](../tests/s26/ingestionConvergence.test.ts) | ci | Python 3.10 to 3.13. PyPI has 0.1.0b1: capture only. The version in this repository adds acknowledgements, handoffs and registered checkpoints. After a lost answer, 0.1.0 can store one boundary twice. |
| Webhook capture (`capture-webhook`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [webhook.ingest.test.ts](../tests/s16/webhook.ingest.test.ts) | ci | The REST contract, called by an HTTP client. No n8n workflow was executed. |
| OTLP/HTTP traces (`capture-otlp`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [otlp.ingest.test.ts](../tests/s16/otlp.ingest.test.ts), [otlp.integrity.test.ts](../tests/s16/otlp.integrity.test.ts) | ci | Traces from the official Node exporter (JSON) and Python exporter (protobuf). No gRPC, metrics or logs. Spans are observation, never replay. |
| OTLP/gRPC, metrics and logs (`capture-otlp-other`) | UNSUPPORTED | none | nothing | Use OTLP/HTTP traces. |
| LangGraph adapter (`adapter-langgraph`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [adapters.test.ts](../tests/s16/adapters.test.ts) | ci | Python 3.11 or newer, langgraph 1.3.6, a StateGraph with a scripted model. Not LangGraph.js or Studio. Checkpoints are observed and cannot be restored. |
| OpenAI Agents adapter (`adapter-openai-agents`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [adapters.test.ts](../tests/s16/adapters.test.ts) | ci | Python, openai-agents 0.30.0, the real Runner with a scripted model, so model calls of a live provider were not seen. Not the TypeScript SDK. |
| Native adapters for CrewAI, Claude Agent SDK and n8n (`adapter-other-frameworks`) | UNSUPPORTED | none | nothing | No adapter exists. Use an SDK, REST or OTLP. |
| Artifact import (`import-artifact`) | QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [import.test.ts](../tests/s16/import.test.ts), [import.isolation.test.ts](../tests/s19/import.isolation.test.ts), [ingestionConvergence.test.ts](../tests/s26/ingestionConvergence.test.ts) | ci | JSON up to 2 MB. An imported artifact is as trustworthy as whoever exported it. Its boundaries are not imported, so it cannot be replayed. |
| Agent identity and handoffs (`capture-handoffs`) | PARTIALLY_QUALIFIED | [p1RuntimeEvidence.test.ts](../lib/core/contracts/__tests__/p1RuntimeEvidence.test.ts), [e2e.offline.test.ts](../research/swarmguard-testbed/__tests__/e2e.offline.test.ts), [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [capture.test.ts](../tests/s27/capture.test.ts) | ci | Recorded when the client declares them. One external framework, OpenAI Agents, was qualified. |

## Store and observe

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| Redaction before storage (`redaction`) | PARTIALLY_QUALIFIED | [redaction.test.ts](../lib/core/capture/__tests__/redaction.test.ts), [otlp.integrity.test.ts](../tests/s16/otlp.integrity.test.ts), [adversarial.test.ts](../tests/s35/adversarial.test.ts) | ci | Pattern-based: a secret in an unknown format is stored as sent. STRUCTURE_ONLY avoids payloads. |
| File store (`persistence-files`) | QUALIFIED | [dataIntegrity.test.ts](../tests/s26/dataIntegrity.test.ts), [ingestionConvergence.test.ts](../tests/s26/ingestionConvergence.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [qualify-crash.mjs](../scripts/qualify-crash.mjs), [recovery.test.ts](../tests/s29/recovery.test.ts), [upgrade.test.ts](../tests/s29/upgrade.test.ts), [qualify-lifecycle.mjs](../scripts/qualify-lifecycle.mjs), [qualify-upgrade.mjs](../scripts/qualify-upgrade.mjs) | ci | One machine. Beyond about 10 agents at once, use PostgreSQL: [measured limits](operations/support-and-limits.md). Killed processes were tested at chosen points, power loss was not. |
| PostgreSQL store (`persistence-postgres`) | QUALIFIED | [dataIntegrity.test.ts](../tests/s26/dataIntegrity.test.ts), [ingestionConvergence.test.ts](../tests/s26/ingestionConvergence.test.ts), [postgres.test.ts](../tests/s19/postgres.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [qualify-crash.mjs](../scripts/qualify-crash.mjs), [qualify-two-servers.mjs](../scripts/qualify-two-servers.mjs), [upgrade.test.ts](../tests/s29/upgrade.test.ts), [storeContracts.test.ts](../tests/s29/storeContracts.test.ts), [qualify-lifecycle.mjs](../scripts/qualify-lifecycle.mjs), [qualify-upgrade.mjs](../scripts/qualify-upgrade.mjs) | ci | PostgreSQL 14 to 18, up to two servers on one database. PgBouncer was tested by hand, in transaction mode [with one setting](operations/support-and-limits.md#recommended-setups). No managed provider or replica was tested. |
| Crash recovery (`crash-recovery`) | QUALIFIED | [qualify-crash.mjs](../scripts/qualify-crash.mjs), [recovery.test.ts](../tests/s29/recovery.test.ts) | ci | Killed server processes at the listed points and under load. Not power loss, a full disk or a failed database host. |
| Execution graph and timeline (`execution-graph`) | PARTIALLY_QUALIFIED | [buildVisualRunGraph.test.ts](../lib/visualGraph/__tests__/buildVisualRunGraph.test.ts), [genericity.test.ts](../lib/visualGraph/__tests__/genericity.test.ts), [connect-agent.spec.ts](../tests/browser/connect-agent.spec.ts) | ci | Timeline playback is not replay. Large runs were not measured. |
| Context and memory diagnostics (`context-memory-diagnostics`) | EXPERIMENTAL | [contextIntelligence.test.ts](../lib/core/intelligence/__tests__/contextIntelligence.test.ts), [memoryIntelligence.test.ts](../lib/core/intelligence/__tests__/memoryIntelligence.test.ts) | ci | Heuristics on fixtures. No real agent run confirmed their findings. |

## Reproduce

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| Recorded-boundary replay (`replay-recorded`) | QUALIFIED | [replayRuntime.test.ts](../lib/core/replay/__tests__/replayRuntime.test.ts), [runtimeTrust.test.ts](../lib/core/replay/__tests__/runtimeTrust.test.ts), [boundaryResolver.test.ts](../lib/core/replay/__tests__/boundaryResolver.test.ts), [sideEffects.test.ts](../tests/s28/sideEffects.test.ts) | ci | Substitutes recorded outputs. A self-check of the recording is not a re-run of the agent. |
| Host replay (TypeScript agents) (`replay-host-typescript`) | QUALIFIED | [externalReplayFork.test.ts](../tests/s13/externalReplayFork.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [qualify-replay.mjs](../scripts/qualify-replay.mjs), [divergenceCorpus.test.ts](../tests/s28/divergenceCorpus.test.ts), [sideEffects.test.ts](../tests/s28/sideEffects.test.ts) | ci | Qualified on three synthetic reference agents of this repository, with retries, branches, streams and interruptions. No outside integration yet. The server checks that a result fits the recording and who signed it; it cannot see whether the host ran. |
| Host replay (Python agents) (`replay-host-python`) | UNSUPPORTED | [hostRunner.ts](../lib/core/external/hostRunner.ts), [0010-python-host-replay.md](../docs/adr/0010-python-host-replay.md) | nothing | Answers UNSUPPORTED_HOST_LANGUAGE. Not planned for V1. |
| Operating-system isolation for host code (`replay-isolation`) | UNSUPPORTED | [S13-execution-boundaries.md](../docs/security/S13-execution-boundaries.md) | nothing | Network blocking intercepts Node APIs. Run untrusted code in your own container. |
| Checkpoint observation (`checkpoint-observation`) | QUALIFIED | [externalReplayFork.test.ts](../tests/s13/externalReplayFork.test.ts), [sdkParity.test.ts](../tests/s13/sdkParity.test.ts) | ci | Says that a checkpoint was reached. Never restorable. |
| Checkpoint restoration and fork (`checkpoint-restoration`) | QUALIFIED | [externalReplayFork.test.ts](../tests/s13/externalReplayFork.test.ts), [forkRuntime.test.ts](../lib/core/fork/__tests__/forkRuntime.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [qualify-replay.mjs](../scripts/qualify-replay.mjs), [checkpoints.test.ts](../tests/s28/checkpoints.test.ts) | ci | JavaScript and TypeScript hosts, three reference agents, files and PostgreSQL. A snapshot with redacted state cannot be restored. A process is not restored, only the state that the agent registered. |

## Diagnose and experiment

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| Run comparison (`comparison`) | QUALIFIED | [runComparison.test.ts](../lib/core/comparison/__tests__/runComparison.test.ts), [evidenceAuthority.test.ts](../tests/s26/evidenceAuthority.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs) | ci | Finds where runs differ, not why. Both runs must belong to one project. |
| Investigations and hypotheses (`investigations`) | QUALIFIED | [investigation.test.ts](../tests/s17/investigation.test.ts), [restart.test.ts](../tests/s19/restart.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs) | ci | One operator. No per-user authorship. |
| Verification of investigation experiments (`experiment-verification`) | PARTIALLY_QUALIFIED | [experiment.test.ts](../tests/s18/experiment.test.ts), [qualification.test.ts](../tests/s18/qualification.test.ts), [evidenceAuthority.test.ts](../tests/s26/evidenceAuthority.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs) | ci | The server derives it, partly from what the replay runner reports, and names who signed that. Holds for the tested case, not in general. |
| Evaluation campaigns (`experiment-batches`) | EXPERIMENTAL | [experimentPlanningAndGovernor.test.ts](../lib/core/experiment/__tests__/experimentPlanningAndGovernor.test.ts), [referenceProofs.test.ts](../lib/core/experiment/__tests__/referenceProofs.test.ts) | ci | Called experiments before Sprint 32. Fixture adapters. No paid model was called. |

## Verify and prevent regression

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| Deterministic evaluation (`evals-deterministic`) | QUALIFIED | [gradersAndRunner.test.ts](../lib/core/evals/__tests__/gradersAndRunner.test.ts), [dataIntegrity.test.ts](../tests/s26/dataIntegrity.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [datasets.test.ts](../tests/s32/datasets.test.ts) | ci | A completed evaluation is not a passed task. Datasets from before Sprint 32 must be released once before they can gate. |
| Model-graded evaluation (`evals-model-graded`) | IMPLEMENTED_UNVERIFIED | [modelJudge.ts](../lib/core/evals/graders/modelJudge.ts) | nothing | Never run against a model provider in this repository's qualification. |
| Baselines and regression gate (`regression-gate`) | QUALIFIED | [regressionEngine.test.ts](../lib/core/regression/__tests__/regressionEngine.test.ts), [gatePreconditions.test.ts](../tests/s26/gatePreconditions.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [releaseGate.test.ts](../tests/s32/releaseGate.test.ts), [qualify-release-gate.mjs](../scripts/qualify-release-gate.mjs), [freeze.test.ts](../tests/contracts/freeze.test.ts) | ci | A pass holds for the given cases and checks. The HTTP route answers 200 for every verdict: read exit_code, or use the client. |
| Release gate in CI (`ci-release-gate`) | QUALIFIED | [qualify-release-gate.mjs](../scripts/qualify-release-gate.mjs), [gateCredential.test.ts](../tests/s32/gateCredential.test.ts), [gateScript.test.ts](../tests/s35/gateScript.test.ts), [qualify-lifecycle.mjs](../scripts/qualify-lifecycle.mjs) | ci | GitHub Actions and plain shell, on Linux, macOS and Windows. The sample project lives in this repository; no outside project uses it yet. |
| Moody Blues verdicts (`moody-blues-evidence`) | QUALIFIED | [qualify-moody-blues.mjs](../scripts/qualify-moody-blues.mjs), [__tests__](../lib/integrations/moody-blues/__tests__), [evidenceAuthority.test.ts](../tests/s26/evidenceAuthority.test.ts) | ci | Tested with one pinned commit of Moody Blues, a source snapshot: it has no release yet. An unsigned external assertion. Reeprov checks that a bundle is consistent, not that it is authentic. |
| Signed runner results (`evidence-authenticity`) | QUALIFIED | [attribution.test.ts](../tests/s29/attribution.test.ts), [qualify-replay.mjs](../scripts/qualify-replay.mjs) | ci | Replay and fork results only. A signature names the registered key, not the truth of the result. Captured records are not signed. |
| Policy drift, capability snapshots and release evidence (`drift-and-release-evidence`) | IMPLEMENTED_UNVERIFIED | [detector.ts](../lib/core/policyDrift/detector.ts), [snapshot.ts](../lib/core/capability/snapshot.ts), [snapshot.ts](../lib/core/releases/snapshot.ts) | nothing | Only policy drift has a unit test. No end-to-end run. |

## Operate and secure

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| Project-scoped ingest keys (`project-scoping`) | QUALIFIED | [ingestIsolation.test.ts](../lib/auth/__tests__/ingestIsolation.test.ts), [credentialLifecycle.route.test.ts](../tests/s15.1/credentialLifecycle.route.test.ts), [ingestionConvergence.test.ts](../tests/s26/ingestionConvergence.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [ingestAuthority.test.ts](../tests/s27/ingestAuthority.test.ts), [projectDeletion.test.ts](../tests/s27/projectDeletion.test.ts), [scopedAccess.test.ts](../tests/s29/scopedAccess.test.ts) | ci | Agents, applications and runners each have keys for one project. The owner's key reaches every project. |
| Read-only, runner and gate credentials (`scoped-credentials`) | QUALIFIED | [scopedAccess.test.ts](../tests/s29/scopedAccess.test.ts), [qualify-replay.mjs](../scripts/qualify-replay.mjs), [gateCredential.test.ts](../tests/s32/gateCredential.test.ts), [qualify-release-gate.mjs](../scripts/qualify-release-gate.mjs) | ci | One project per key. For a backend: there are no short-lived tokens for browsers. |
| Access modes (`access-modes`) | QUALIFIED | [routeSecurityContract.test.ts](../lib/auth/__tests__/routeSecurityContract.test.ts), [selfHosted.test.ts](../lib/auth/__tests__/selfHosted.test.ts), [accessBoundary.test.ts](../tests/s26/accessBoundary.test.ts), [localTrust.test.ts](../tests/s27/localTrust.test.ts), [qualify-local-trust.mjs](../scripts/qualify-local-trust.mjs), [adversarial.test.ts](../tests/s35/adversarial.test.ts) | ci | One owner. personal_local answers only connections from the same machine, however the server was started. Behind a proxy, use self_hosted. |
| Multiple users or tenants (`multi-user`) | UNSUPPORTED | none | nothing | One access key per deployment. |
| Project export and import (`project-export`) | QUALIFIED | [portability.test.ts](../tests/s34/portability.test.ts), [qualify-crash.mjs](../scripts/qualify-crash.mjs), [qualify-distribution.mjs](../scripts/qualify-distribution.mjs), [qualify-lifecycle.mjs](../scripts/qualify-lifecycle.mjs) | ci | One project, between files and PostgreSQL in every direction. Without credentials, scan reports and the workflow registry, and never into a project that exists. Not a backup of the server: [portability](operations/project-portability.md). |
| Command line (`cli`) | PARTIALLY_QUALIFIED | [cli.test.ts](../tests/s26/cli.test.ts), [persistenceAndCli.test.ts](../lib/core/evals/__tests__/persistenceAndCli.test.ts), [qualify-golden-lifecycle.mjs](../scripts/qualify-golden-lifecycle.mjs), [qualify-replay.mjs](../scripts/qualify-replay.mjs), [qualify-distribution.mjs](../scripts/qualify-distribution.mjs), [qualify-guide.mjs](../scripts/qualify-guide.mjs), [qualify-lifecycle.mjs](../scripts/qualify-lifecycle.mjs) | ci | Runs from the packed npm package or a checkout, on Linux, macOS and Windows. The package is not published. Commands outside the developer guide are tested less. |
| Container image (`container`) | QUALIFIED | [qualify-container.mjs](../scripts/qualify-container.mjs) | ci | Built from the Dockerfile, linux/amd64. CI upgrades a volume of 0.1.0-beta.1, kills the server, and restores a copy. It also starts the image of the public demo. No image is published. |
| SDKs on npm and PyPI (`sdk-registries`) | PARTIALLY_QUALIFIED | [qualify-connectivity.mjs](../scripts/qualify-connectivity.mjs), [qualify-distribution.mjs](../scripts/qualify-distribution.mjs), [api-stability.md](../docs/architecture/api-stability.md), [qualify-lifecycle.mjs](../scripts/qualify-lifecycle.mjs) | ci | Only 0.1.0-beta.1 / 0.1.0b1 are published. CI installs and runs those, and the packed files of the current version. That version is not published. |
| Repository scanner (`repository-scanner`) | PARTIALLY_QUALIFIED | [scanner.test.ts](../lib/scanner/__tests__/scanner.test.ts), [governance.test.ts](../lib/scanner/__tests__/governance.test.ts) | ci | Static files only. Reading from GitHub was not part of this qualification. |
| LLM auditors (`llm-auditors`) | IMPLEMENTED_UNVERIFIED | [client.ts](../lib/llm/client.ts) | nothing | Off by default. |

## Research and legacy

| Capability | Class | Evidence | Runs in | Limits |
| --- | --- | --- | --- | --- |
| Multi-agent research testbed (`research-testbed`) | EXPERIMENTAL | [e2e.offline.test.ts](../research/swarmguard-testbed/__tests__/e2e.offline.test.ts) | ci | Offline scenarios. Not a product feature. |
| SwarmGuard detection in the product (`swarmguard-detection`) | PLANNED | [swarmguard-methodology.md](../docs/research/swarmguard-methodology.md) | nothing | Optional and after V1. |
| Names from before the rename to Reeprov (`legacy-names`) | DEPRECATED | [client.test.ts](../packages/client-typescript/tests/client.test.ts), [agentpulse-to-reeprov.md](../docs/migration/agentpulse-to-reeprov.md) | ci | Old client classes, environment variables and commands still work. |
