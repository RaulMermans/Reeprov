# Reeprov Documentation Index

Welcome to the Reeprov documentation. Reeprov is local-first debugging, offline replay, and reproducibility infrastructure for external AI agents.

---

## 1. Getting Started
- **[Developer guide](developer-guide.md)** — Install, record, evaluate, block a regression, move and upgrade. CI runs its commands.
- [Quick Start Guide](../README.md#quick-start) — Local clone, installation, and first launch.
- [Migration Guide](migration/agentpulse-to-reeprov.md) — Upgrading from AgentPulse to Reeprov.
- [Connect Your Agent](product/connect-agent.md) — unified five-stage onboarding.
- [Onboarding ADR](architecture/os-onboarding.md)
- [Connection diagnostics](product/connection-diagnostics.md)
- [Sprint 15](sprints/S15-universal-agent-connectivity.md)
- [Sprint 15.1 qualification](sprints/S15.1-connectivity-qualification.md)
- [Sprint 16 universal ingestion](sprints/S16-universal-ingestion.md)
- [Sprint 17 persistent investigations](sprints/S17-investigation-workspace.md)
- [Sprint 18 experimentation](sprints/S18-experimentation-verification.md)
- [Sprint 26 V1 foundation](sprints/S26-v1-foundation.md) · [acceptance](testing/S26-acceptance.md)
- [Sprint 28 replay and checkpoints](sprints/S28-replay-and-checkpoints.md) · [acceptance](testing/S28-acceptance.md)
- [Sprint 29 evidence integrity](sprints/S29-evidence-integrity.md) · [acceptance](testing/S29-acceptance.md)
- [Sprint 32 release gates in CI](sprints/S32-continuous-reliability.md) · [acceptance](testing/S32-acceptance.md)
- [Sprint 34 distribution and adoption](sprints/S34-distribution-and-adoption.md) · [acceptance](testing/S34-acceptance.md)
- [Sprint 35 V1.0 qualification](sprints/S35-v1-qualification.md) · [acceptance](testing/S35-acceptance.md)
- **[Block a release from CI](integrations/ci-release-gate.md)** — with [the gate contract](evaluation/release-gate.md) and [datasets](evaluation/datasets.md).
- **[Replay contracts](replay/host-contract.md)** — make an agent replayable, with or without Studio.
- [Investigation architecture](architecture/investigations.md)
- [Investigation experiments](architecture/experimentation.md)
- [OpenTelemetry](integrations/opentelemetry.md)
- [Cloud Run qualification](testing/S15.1-cloud-run.md)
- [Browser testing](testing/browser-testing.md)
- [Three-agent qualification](testing/three-agent-qualification.md)
- [First Run Experience](product/first-run.md) — Walkthrough of what to expect on initial execution.

## 2. Product Guides
- [Studio Navigation](product/studio-navigation.md) — Reeprov OS domains and workspace structure.
- [OS routes](product/os-routes.md) — Canonical paths and legacy aliases.
- [OS design tokens](product/os-design-system.md)
- [Capabilities](CAPABILITIES.md) — What works, how it was proven, and its limits.
- [OS shell ADR](architecture/os-shell.md)
- [Run Debugger](product/run-debugger.md) — Trajectory inspection, step graphs, token usage, and boundary analysis.
- [Eval Studio](product/eval-studio.md) — Test suites, evaluation datasets, and automated model benchmarks.
- [Evaluation campaigns](product/experiment-lab.md) — Compare variants of an agent over the same cases.
- [Regression Studio](product/regression-studio.md) — Release baselines, drift detection, and pre-merge release gates.
- [Context Intelligence](product/context-intelligence.md) — Model prompt provenance and token breakdown analysis.
- [Memory Intelligence](product/memory-intelligence.md) — State lifecycle, memory read/write boundaries, and ablation.

## 3. Operating Modes & Privacy
- [Personal Local Mode](product/personal-local-mode.md) — Zero-login loopback bound mode (`127.0.0.1` / `::1`).
- [Self-Hosted Mode](product/self-hosted-mode.md) — Private server hosting with HttpOnly session authentication.
- [Privacy Model](product/privacy.md) — Local-first guarantees, zero cloud uploads, and operator data ownership.
- [Deployment Modes Specification](architecture/deployment-modes.md) — In-depth architectural threat models and environment triggers.

## 4. Integration & SDKs
- [Integration Overview](INTEGRATION_GUIDE.md) — Broad telemetry and trace ingestion guide.
- [TypeScript Client SDK (`@reeprov/client`)](../packages/client-typescript/README.md) — Official Node.js/TypeScript SDK.
- [Python Client SDK (`reeprov-client`)](../packages/client-python/README.md) — Official pure-stdlib Python SDK.
- **[HTTP API](api-reference.md)** — Every route for project keys, errors and exit codes.
- [REST Ingest API](../examples/integrations/rest/README.md) — Direct HTTP endpoints for custom runtimes.
- [Show reliability information in your own application](integrations/external-applications.md) — Read-only access from a backend.
- [Framework Integration Strategy](integrations/frameworks.md) — Adapter status and community contracts.
- [OTLP](integrations/opentelemetry.md) · [LangGraph](integrations/langgraph.md) · [OpenAI Agents](integrations/openai-agents.md) · [Webhooks](integrations/webhook.md) · [Artifact import](integrations/artifact-import.md) · [Moody Blues MCP proxy](integrations/moody-blues-mcp-proxy.md) and [its contract](integrations/moody-blues-contract.md)

## 5. Architecture Specifications
- [Architecture map](architecture/architecture-map.md) — Subsystems, contract ownership, persistence guarantees, neighbouring systems.
- [Technical debt](TECHNICAL_DEBT.md) — Known problems and what blocks V1.
- [System Architecture](ARCHITECTURE.md) — Core component overview and data flows.
- [Data Model & Entities](DATA_MODEL.md) — Projects, runs, steps, boundaries, evals, and baselines.
- [Execution Boundary Model](architecture/boundary-model.md) — Canonical boundary structure and classification tiers.
- [Replay-Grade Capture](architecture/replay-grade-capture.md) — Content deduplication and server-side secret scrubbing.
- [Offline Replay Runtime](architecture/offline-replay-runtime.md) — Deterministic boundary substitution without live APIs.
- [Fork Runtime & Lineage](architecture/fork-runtime.md) — Branching execution from arbitrary intermediate boundaries.
- [Run Comparison Model](architecture/run-comparison-model.md) — Divergence detection and causal difference analysis.
- [Evaluation Model](architecture/evaluation-model.md) — Metrics, scoring functions, and automated assertions.
- [Regression Gates](architecture/regression-gates.md) — Drift detection and release gate enforcement.
- [Project Model & Scoping](architecture/project-model.md) — Project-scoped credentials and tenant isolation.
- [Access Control](architecture/access-control.md) — Authentication, session cookies, and loopback enforcement.
- [Local Data Layout](architecture/local-data-layout.md) — Directory layout in `~/.reeprov/`.
- [API Stability & Classification](architecture/api-stability.md) — Public, experimental, and internal stability contracts.

## 6. Security
- [Security Policy](../SECURITY.md) — Supported versions and vulnerability disclosure process.
- **[Security dossier](security/security-dossier.md)** — Assets, attackers, findings, and the brief for an independent reviewer.
- [Evidence trust model](security/evidence-trust-model.md) — What a record, a signature and a verdict prove.
- [Capture & Secret Redaction](security/capture-and-redaction.md) — Multi-family secret scrubbing rules.
- [Fork Safety](security/fork-safety.md) — Side-effect tier gates during replay and branching.
- [Offline Replay Safety](security/offline-replay-safety.md) — Preventing accidental external side effects during replay.
- [Security Telemetry](architecture/security-telemetry.md) — Audit logging and policy enforcement.

## 7. Contributing & Maintenance
- [Contributing Guide](../CONTRIBUTING.md) — Dev environment, quality gates (`npm run ci`), and PR conventions.
- [Code of Conduct](../CODE_OF_CONDUCT.md) — Contributor Covenant v2.1.
- [Scanner governance score](GOVERNANCE.md) — How the repository scanner classifies and scores.
- [Release Process](maintainers/release-process.md) — Maintainer instructions for packaging and releasing.
- [Production QA Checklist](production-qa-checklist.md) — Manual verification procedures.

## 8. Specifications & Schemas
- [Trace Schema](trace_schema.md) — Canonical trace event schema.
- [Workflow Specification](workflow_spec.md) — Declarative agent workflow schemas.
- [Evaluation Plan](evaluation_plan.md) — Evaluation framework design.
- [Move a project between servers](operations/project-portability.md) — Archive format, guarantees and limits.
- [Publication checklist](releases/publication-checklist.md) · [External adoption test](testing/external-adoption-protocol.md) — Both open.
- [Upgrade, backup and recovery](operations/migration-and-recovery.md) — For operators.
- **[Support and limits](operations/support-and-limits.md)** — Tested platforms, measured limits, recommended setups.
- [Deployment Guide](DEPLOYMENT.md) — Infrastructure deployment options.
- [Roadmap](ROADMAP.md) — The way to V1.0, and history.
- [Sprint P2 Multi-Agent Testbed](sprints/P2-universal-multi-agent-testbed.md) — Research laboratory (not SwarmGuard).
- [P2 verification](testing/p2-multi-agent-testbed.md) — Offline / live-guard reproduction.
- [Sprint P3 Research Infrastructure](sprints/P3-research-infrastructure.md) — Capture, isolation, baselines, evaluation (not SwarmGuard).
- [P3 verification](testing/p3-research-infrastructure.md) — Observability matrix and reproduction.
- [SwarmGuard methodology](research/swarmguard-methodology.md) — Frozen experimental protocol.

## 9. Historical & Internal
- [Product Specification](PRODUCT_SPEC.md) — The original repository scanner.
- [North Star Vision](architecture/reeprov-north-star.md) — Initial project vision.
- [North Star Reconciliation](architecture/north-star-reconciliation.md) — Milestone reconciliation.
- [Capability History](architecture/capability-history.md) — Sprint-by-sprint development history.
- [Release Evidence](architecture/release-evidence.md) — Dogfood verification and test artifacts.
- [Auditor Agents](AUDITOR_AGENTS.md) — Historical static scanning specs.
