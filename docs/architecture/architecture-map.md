# Architecture map

Written from the source in Sprint 26. It says who owns what. [ARCHITECTURE.md](../ARCHITECTURE.md) describes the layers and the scanner; [CAPABILITIES.md](../CAPABILITIES.md) alone states maturity; debt numbers refer to [TECHNICAL_DEBT.md](../TECHNICAL_DEBT.md).

```mermaid
flowchart LR
  Agent["Your agent (its own process)"] -->|SDK, REST, OTLP, import| Ingest["2. Ingestion"]
  MB["Moody Blues"] -->|evidence bundle| Ingest
  Ingest --> Runs["3-4. Canonical run and evidence"]
  Runs --> Replay["6. Replay"]
  Host["7. Host runner (developer's machine)"] -->|replay and fork results| Runs
  Runs --> Compare["8. Comparison"]
  Runs --> Evals["9. Evaluation"]
  Replay & Compare & Evals --> Case["10-11. Investigation: derived verification"]
  Evals --> Gate["9. Baseline and gate"]
  Runs --> Views["5, 12. Graph and diagnostics"]
```

## Permanent principles

1. **Consumer independence.** Reeprov does not know who uses it. No engine names, imports or branches on a consuming project. An agent becomes capturable, replayable and restorable through documented, versioned contracts, without a change to Reeprov.
2. **API first.** Every core capability works through a documented API or the CLI before it has a screen. Studio shows and starts what the engines do. It owns no execution, comparison or evidence logic.

## Contract ownership

One owner decides each fact. Everything else reads it.

| Fact | Decided by | A caller can |
| --- | --- | --- |
| Project of a record | The ingest key (`lib/auth/accessControl.ts`) | Name it; a mismatch is refused |
| Identity of a boundary | The client: `boundary_id` and `sequence_index` | Repeat it unchanged, not reuse it for other content |
| Identity of an event | The client: `event_id` within a run | The same |
| Terminal status of a run | `POST /api/runs/complete` and `/fail`, lowered by failed evaluations | Ask for "completed"; failed evaluations still count |
| Origin and authority of evidence | The server, by how the evidence arrived (`contracts/evidence.ts`) | Not raise it |
| Whether a run can be replayed | `replayabilityClassifier.ts` from the recorded boundaries | Declare a side-effect class |
| Whether a checkpoint can be restored | `assessCheckpoint` (`fork/restorability.ts`) | Register state and an adapter |
| Improvement | `assessImprovementClaim` (`comparison/improvementClaim.ts`) | Not claim it |
| "Verified" in an investigation | `deriveVerificationRecord` (`investigation/verification.ts`) | Not set it |
| Gate verdict | `RegressionGateEngine.evaluateGate`, for the API and the CLI | Choose the policy |
| Contents of a suite version | The first save | Add a new version |
| Stored state | PostgreSQL if `DATABASE_URL` is set, else files | Not mix them |
| Maturity of a capability | `docs/capabilities.json` | Nothing |

"Verified" rests on what the host runner reports. The server checks that the report fits the recording and who signed it. It cannot see the developer's machine: [trust model](../security/evidence-trust-model.md).

## Persistence guarantees

| Guarantee | Files | PostgreSQL |
| --- | --- | --- |
| Concurrent writers to one run lose nothing | Yes, across processes on one machine (lock file) | Yes, across servers (advisory locks) |
| Repeating a record changes nothing | Yes | Yes |
| Reusing an id for other content is refused | Yes | Yes |
| One request is stored whole or not at all: run record, canonical record, payloads, checkpoint, used challenge | Yes, through a journal that the next reader or writer finishes | Yes, one transaction |
| An acknowledged request survives a killed server | Yes, at the [tested points](../testing/S29-acceptance.md#crash-campaign) | Yes, same |
| Events are canonical evidence at once, also without an end of the run | Yes | Yes |
| Damaged evidence is an error, never "not found" | Yes, 409 | Yes, 409 |
| Several servers | No. One store directory belongs to one machine | Yes, two were [tested](../testing/S29-acceptance.md#two-servers) |
| A failed write is reported as failed | Yes | Yes |
| Interrupted index write | Rebuilt from the run files | Not applicable |
| Payloads above 4 KB are stored and deleted with their run | Yes | Yes |
| Evidence survives losing the server's disk | No | Yes |
| Backup and restore | Copy the store directory while the server is stopped | `pg_dump` and `psql` |
| Deleting a project removes its evidence | Yes | Yes, on every server. Backups and logs are [not reached](../operations/migration-and-recovery.md#deletion) |

Files are not a database. The journal makes one change recoverable for readers that go through Reeprov; a program that opens the files itself can see half of one.

Migrations have versions, run once, and only add. Before an upgrade, back up: [upgrade, backup and recovery](../operations/migration-and-recovery.md).

## Neighbouring systems

Reeprov needs none of these, and none of them needs Reeprov.

| System | Owns | Meets Reeprov through |
| --- | --- | --- |
| **Reeprov** | Recorded evidence, observation, reproduction, investigations, verification of a candidate fix, regression and release gates | |
| **Moody Blues** | Fault injection, synthetic environments, independent state oracles, adversarial experiments | `moody_blues.proxy_evidence.v1`, pushed. Reeprov never calls it. Its verdict is asserted |
| **Applied AI Operations** | Governed workflow orchestration, human approval, durable business execution | Nothing today. It could send evidence like any agent |
| **IRIS, Virtual Insanity** | Their own agent behaviour | Optional SDK or REST capture. No code here depends on them |

Reeprov does not orchestrate agents, inject faults, approve business actions, or change production.

## Subsystems

### 1. Connectivity and SDKs

| | |
| --- | --- |
| Code | `packages/client-typescript`, `packages/client-python`, `lib/studio/connectMethods.ts`, `components/projects/ConnectAgentWizard.tsx` |
| Owner of the truth | `CONNECT_METHODS` for what onboarding offers |
| Public contract | `ReeprovClient` in both languages; REST ingest routes |
| Internal contract | `lib/studio/setupSnippets.ts`, `capabilityProfile.ts` |
| Depends on | REST ingest (2), ingest keys (15) |
| Persists | Nothing on the client; a failed send is reported in the acknowledgement |
| Verified by | `npm run test:sdk`, `npm run test:qualify`, `tests/s13/sdkParity.test.ts` |
| Fails when | `failOpen` is on: the agent continues and the evidence is missing. The acknowledgement says so |
| Duplicates and inconsistencies | Client names from before the rename are aliases of the same classes |
| Security boundary | The ingest key stays on the server side of the agent |
| Maturity | `capture-typescript`, `capture-python` |

### 2. Trace ingestion

| | |
| --- | --- |
| Code | `app/api/runs/{start,complete,fail}`, `app/api/traces/{events,boundaries}`, `app/api/v1/traces`, `app/api/ingest/import`, `lib/ingest` |
| Owner of the truth | `ingestBoundaries.ts` for boundaries, `runStore.appendTraceEvents` for events |
| Public contract | JSON bodies and per-record outcomes `ACCEPTED`, `DUPLICATE`, `OBSERVATION_RECORDED`, `REJECTED` |
| Internal contract | `NormalizationResult` (`lib/ingest/types.ts`), written by `lib/ingest/persist.ts` |
| Depends on | 3, 15, 16 |
| Persists | Through 3 and 4 |
| Verified by | `tests/s16`, `tests/s26/ingestionConvergence.test.ts` |
| Fails when | A record that conflicts with a stored one is rejected and the first one stays |
| Duplicates and inconsistencies | REST events and adapters reach the same store by two routes; the convergence tests hold them together |
| Security boundary | Project identity comes from the key, never from the payload |
| Maturity | `capture-rest`, `capture-otlp`, `import-artifact` |

### 3. Canonical execution records

| | |
| --- | --- |
| Code | `lib/core/contracts/runArtifact.ts`, `lib/core/capture/persistence.ts`, `lib/runs` |
| Owner of the truth | `RunArtifact` for evidence, `RunRecord` for status and lists |
| Public contract | `RunArtifact` schema `1.0.0-alpha`; `GET /api/runs/{id}/canonical` |
| Internal contract | `mutateCanonicalRun`, `withRunWriteLock`, `legacyRunAdapter` |
| Depends on | 16 |
| Persists | `runs/`, `canonical_runs/`; `ap_runs`, `ap_canonical_runs` and their child tables |
| Verified by | `lib/core/contracts/__tests__`, `lib/core/capture/__tests__/persistence.test.ts`, `tests/s26/dataIntegrity.test.ts` |
| Fails when | A damaged canonical record answers 409 `evidence_corrupted` and qualifies for nothing |
| Duplicates and inconsistencies | **Two records per run.** Every change writes both in one transaction. Merging them is debt D29 |
| Security boundary | Redacted before storage |
| Maturity | `persistence-files`, `persistence-postgres` |

### 4. Evidence storage and provenance

| | |
| --- | --- |
| Code | `lib/core/capture/{contentStore,hashing,integrity,redaction}.ts`, `lib/core/contracts/evidence.ts`, `lib/core/evidence/exportBundle.ts` |
| Owner of the truth | `EvidenceProvenance`: origin and authority |
| Public contract | Run evidence and export bundle |
| Internal contract | `ContentStore` for payloads above 4 KB, `validateEvidenceIntegrity` |
| Depends on | 3, 16 |
| Persists | `blobs/`, `ap_content_blobs` |
| Verified by | `p1RuntimeEvidence.test.ts`, `sprint5EvidencePlane.test.ts` |
| Fails when | A redacted payload cannot be replayed |
| Duplicates and inconsistencies | None found |
| Security boundary | Hashes detect change after arrival, not falsehood |
| Maturity | `redaction`, `evidence-authenticity` |

### 5. Execution graph and visualization

| | |
| --- | --- |
| Code | `lib/visualGraph`, `lib/runs/runGraph.ts`, `components/proof-layer/VisualExecutionCanvas.tsx` |
| Owner of the truth | `buildVisualRunGraph`, derived on read |
| Public contract | None |
| Internal contract | `VisualRunGraph` |
| Depends on | 3 |
| Persists | Nothing |
| Verified by | `lib/visualGraph/__tests__`, `tests/browser` |
| Fails when | A graph shows only what was recorded |
| Duplicates and inconsistencies | A card-row view remains behind a debug toggle. `lib/visualGraph/replay.ts` is timeline playback, a misleading name (D9) |
| Security boundary | Payloads are shown as data, never run |
| Maturity | `execution-graph` |

### 6. Replay

| | |
| --- | --- |
| Code | `lib/core/replay` |
| Owner of the truth | `ReplayResult` |
| Public contract | [Replay contracts](../replay/host-contract.md); `GET /api/contracts`, `GET /api/runs/{id}/replay-eligibility`, `/api/runs/{id}/replays` |
| Internal contract | `BoundaryResolver`: the only code that answers a call from a recording. The host runner, the server's self-check, the in-process SDK and forks all use it. `assessReplay`: the only answer to "can this be replayed?" |
| Depends on | 3, 4 |
| Persists | `replays/`, `ap_replay_runs` |
| Verified by | `lib/core/replay/__tests__`, `tests/s28` |
| Fails when | A missing or changed boundary is a divergence, never a live call |
| Duplicates and inconsistencies | None found. A self-check of a recording runs no host step and says so |
| Security boundary | No side effect is executed |
| Maturity | `replay-recorded` |

### 7. Host replay and checkpoint restoration

| | |
| --- | --- |
| Code | `lib/core/external/{hostRunner,uploadValidation,capabilities}.ts`, `lib/core/capture/checkpointRegistration.ts`, `lib/core/fork/restorability.ts` |
| Owner of the truth | `assessCheckpoint` |
| Public contract | `ReeprovHostAdapter`, host contract 1.0; `reeprov host-replay`, `host-fork`, `host-describe` |
| Internal contract | `host_execution.kind`: `HOST_REEXECUTED` or `RECORDED_SELF_CHECK` |
| Depends on | 6, 8, 17 |
| Persists | Through 6 and 8 |
| Verified by | `tests/s13/externalReplayFork.test.ts`, `tests/s28`, `scripts/qualify-replay.mjs`, golden lifecycle |
| Fails when | State hash, cursor or adapter does not match: refused |
| Duplicates and inconsistencies | None found |
| Security boundary | Agent code runs on the developer's machine only. No OS isolation. A signature says which registered runner sent a result, not that it told the truth |
| Maturity | `replay-host-typescript`, `checkpoint-restoration` |

### 8. Forking and comparison

| | |
| --- | --- |
| Code | `lib/core/fork`, `lib/core/comparison` |
| Owner of the truth | `RunLineage`; `RunComparison` |
| Public contract | `POST /api/runs/{id}/forks`, `POST /api/runs/compare` |
| Internal contract | `verdictPolicy`, `assessImprovementClaim` |
| Depends on | 3, 6 |
| Persists | Lineage inside the run; `comparisons/`, `ap_run_comparisons` |
| Verified by | `forkRuntime.test.ts`, `runComparison.test.ts` |
| Fails when | Runs of two projects are refused (409) |
| Duplicates and inconsistencies | None found |
| Security boundary | A fork cannot change its parent |
| Maturity | `comparison`, `checkpoint-restoration` |

### 9. Evaluations and regression gates

| | |
| --- | --- |
| Code | `lib/core/evals`, `lib/core/regression` |
| Owner of the truth | `EvaluationRun`; `RegressionGateResult` from `RegressionGateEngine` |
| Public contract | `/api/evals/*`, `/api/baselines`, `/api/regressions/*`, `reeprov gate`, `integrations/ci`: [datasets](../evaluation/datasets.md), [release gate](../evaluation/release-gate.md) |
| Internal contract | `decideRelease`, the only way to a stored decision; grader registry; `RegressionGatePolicy` |
| Depends on | 3, 8 |
| Persists | `evals/`, `regressions/`; `ap_eval_*`, `ap_regression_*` |
| Verified by | `gradersAndRunner.test.ts`, `regressionEngine.test.ts`, `tests/s26/gatePreconditions.test.ts`, `tests/s32`, `npm run test:release-gate` |
| Fails when | Baseline invalid, versions differ, or evidence missing: the gate does not pass, and says which |
| Duplicates and inconsistencies | `EvalResult` events from agents and `EvaluationRun`s are different things with similar names |
| Security boundary | Only the server's graders decide a gate |
| Maturity | `evals-deterministic`, `regression-gate` |

### 10. Investigation workspace

| | |
| --- | --- |
| Code | `lib/core/investigation/{service,persistence,references}.ts` |
| Owner of the truth | `Investigation` |
| Public contract | `/api/investigations` |
| Internal contract | Evidence references by kind and id; `version` for concurrency |
| Depends on | 3, 6, 8, 9 |
| Persists | `investigations/`, `ap_investigations` |
| Verified by | `tests/s17`, `tests/s19/restart.test.ts` |
| Fails when | A stale `version` is a 409 |
| Duplicates and inconsistencies | None found |
| Security boundary | References must resolve inside the project |
| Maturity | `investigations` |

### 11. Experiment management

| | |
| --- | --- |
| Code | `lib/core/investigation/{experimentWorkflow,verification,fingerprint}.ts`, `lib/core/experiment` |
| Owner of the truth | `deriveVerificationRecord` for "verified" |
| Public contract | `PATCH /api/investigations/{id}` for experiments, `/api/evaluation-campaigns` for campaigns |
| Internal contract | Specification, candidate association, fingerprint |
| Depends on | 6 to 10 |
| Persists | Inside the investigation; campaigns in `experiments/`, a name from before Sprint 32 |
| Verified by | `tests/s18`, `tests/s26/evidenceAuthority.test.ts` |
| Fails when | Evidence that changed since makes a verification stale |
| Duplicates and inconsistencies | None in public names since Sprint 32 ([ADR 0012](../adr/0012-evaluation-campaigns-and-datasets.md)). Code and stored records of campaigns still say experiment |
| Security boundary | A caller's "verified" is ignored or refused |
| Maturity | `experiment-verification`, `experiment-batches` |

### 12. Context and memory diagnostics

| | |
| --- | --- |
| Code | `lib/core/intelligence` |
| Owner of the truth | The analyzers |
| Public contract | `/api/runs/{id}/context-intelligence`, `memory-intelligence` |
| Internal contract | Fixture ablation |
| Depends on | 3 |
| Persists | `ap_context_intelligence_reports`, `ap_memory_intelligence_reports` |
| Verified by | `lib/core/intelligence/__tests__` |
| Fails when | Needs context snapshots; without them the report is empty |
| Duplicates and inconsistencies | None found |
| Security boundary | Advice only |
| Maturity | `context-memory-diagnostics` |

### 13. Framework interoperability

| | |
| --- | --- |
| Code | `lib/ingest/adapters/{otlp,langgraph,openaiAgents,artifact}.ts`, `lib/ingest/registry.ts` |
| Owner of the truth | `INGESTION_ADAPTERS` |
| Public contract | `/v1/traces`; export formats `reeprov-langgraph-1.0.0`, `reeprov-openai-agents-1.0.0` |
| Internal contract | `IngestionAdapter` |
| Depends on | 2 |
| Persists | Through 2 |
| Verified by | `tests/s16`, `tests/s19` |
| Fails when | Unknown spans are stored as plain observations |
| Duplicates and inconsistencies | None found |
| Security boundary | Resource attributes cannot choose the project |
| Maturity | `capture-otlp`, `adapter-langgraph`, `adapter-openai-agents` |

### 14. Moody Blues integration

| | |
| --- | --- |
| Code | `lib/integrations/moody-blues`, `lib/core/evals/graders/moodyBluesProxyOracle.ts` |
| Owner of the truth | Moody Blues owns the verdict; Reeprov owns the stored copy |
| Public contract | [`moody_blues.proxy_evidence.v1`](../integrations/moody-blues-contract.md) |
| Internal contract | `readProxyVerdict` |
| Depends on | 2, 9 |
| Persists | As a run |
| Verified by | `lib/integrations/moody-blues/__tests__`, and `scripts/qualify-moody-blues.mjs` with the real producer |
| Fails when | A bundle that contradicts itself is refused (422) |
| Duplicates and inconsistencies | None found |
| Security boundary | Always `externally_observed` and `asserted`, never `authoritative` |
| Maturity | `moody-blues-evidence` |

### 15. Authentication and project isolation

| | |
| --- | --- |
| Code | `lib/auth`, `lib/projects`, `lib/integrations/ingestKey.ts` |
| Owner of the truth | `accessControl.ts`; `operatingMode.ts` for the mode; `socketPeer.ts` for where a request came from |
| Public contract | `x-reeprov-key`, `Authorization: Bearer`, session cookie |
| Internal contract | Route inventory (`lib/auth/routeInventory.ts`) |
| Depends on | 16 |
| Persists | `integrations/`, `ap_integrations`; keys as hashes |
| Verified by | `lib/auth/__tests__`, `tests/s26/accessBoundary.test.ts`, `tests/s27`, `tests/s29/scopedAccess.test.ts`, `npm run test:local-trust` |
| Fails when | No mode or no key on a public address: closed |
| Duplicates and inconsistencies | None known |
| Security boundary | [Four kinds of keys](access-control.md). Project keys reach one project. The access key belongs to one operator and reaches all |
| Maturity | `project-scoping`, `access-modes` |

### 16. Persistence and storage

| | |
| --- | --- |
| Code | `lib/storage`, `lib/db` |
| Owner of the truth | PostgreSQL when `DATABASE_URL` is set, files otherwise |
| Public contract | None. `ap_*` tables and files may change with a migration |
| Internal contract | `withStoreTransaction` for every change; `recordCollection.ts` for the evidence, credential and key stores; run, project, integration, report and workflow stores have their own |
| Depends on | PostgreSQL or a local disk |
| Persists | Everything |
| Verified by | `tests/s26/dataIntegrity.test.ts`, `tests/s19/postgres.test.ts`, `tests/s29`, `npm run test:crash`, `npm run test:two-servers` |
| Fails when | Database unreachable: the request fails; it is not reported as missing or saved |
| Duplicates and inconsistencies | Five stores have a file and a PostgreSQL implementation each, held together by `tests/s29/storeContracts.test.ts`. Child tables of earlier releases are kept and no longer written |
| Security boundary | File names come from `fileKey`, never from raw ids |
| Maturity | `persistence-files`, `persistence-postgres` |

### 17. CLI and distribution

| | |
| --- | --- |
| Code | `bin`, `scripts/pulse-cli.ts`, `scripts/start-reeprov.ts`, `Dockerfile*`, `.github/workflows` |
| Owner of the truth | `bin/reeprov.mjs` |
| Public contract | Commands of `reeprov` (alias `pulse`) |
| Internal contract | Shares the core with Studio |
| Depends on | 6 to 9 |
| Persists | None of its own |
| Verified by | `tests/s26/cli.test.ts`, `persistenceAndCli.test.ts` |
| Fails when | Runs from a checkout only |
| Duplicates and inconsistencies | One file of 1,900 lines (D6) |
| Security boundary | The launcher refuses `personal_local` on a public address |
| Maturity | `cli`, `container`, `sdk-registries` |

### 18. Research infrastructure

| | |
| --- | --- |
| Code | `research/swarmguard-testbed` |
| Owner of the truth | Its own frozen benchmark |
| Public contract | None |
| Internal contract | Detector and evaluator storage kept apart |
| Depends on | Reads canonical exports (3, 4) |
| Persists | Its own directory |
| Verified by | `research/swarmguard-testbed/__tests__` |
| Fails when | Not a product path |
| Duplicates and inconsistencies | None found |
| Security boundary | Nothing in the product imports it |
| Maturity | `research-testbed` |
