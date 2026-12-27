<div align="center">

  <img src="docs/assets/reeprov-logo.png" alt="REEPROV" width="460" />

  **Any agent. One debugging workspace.**

  Connect your agent. Reproduce the failure. Prove the fix.

  Capture what happened. Replay recorded boundaries. Find the first divergence.<br>
  Test a candidate fix before the same failure reaches production again.

  <p>
    <a href="https://github.com/RaulMermans/Reeprov/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/RaulMermans/Reeprov/actions/workflows/ci.yml/badge.svg"></a>
    <a href="LICENSE"><img alt="Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-63758e"></a>
    <a href="CHANGELOG.md"><img alt="Public beta" src="https://img.shields.io/badge/status-public%20beta-c49043"></a>
    <a href="https://www.npmjs.com/package/@reeprov/client"><img alt="TypeScript SDK on npm" src="https://img.shields.io/npm/v/@reeprov/client?label=TypeScript%20SDK&color=557f90"></a>
  </p>

  [**Live demo**](https://reeprov-474583663492.europe-southwest1.run.app/dashboard) &nbsp;·&nbsp; [**Get started**](#quick-start) &nbsp;·&nbsp; [**Workflow**](#the-debugging-loop) &nbsp;·&nbsp; [**SDKs**](#instrument-your-agent) &nbsp;·&nbsp; [**Docs**](docs/README.md)

  <img src="docs/sprints/s19-screenshots/01-overview.png" alt="Reeprov Studio overview" width="100%" />

</div>

---

> **What evidence means here.** *Recorded*: the SDK sent it. *Replayed*: the code ran again on recorded answers. *Signed*: a known key sent this result. *Independently evaluated*: the server graded it with a fixed suite. *Externally asserted*: somebody else says so. None of them stands for another: [trust model](docs/security/evidence-trust-model.md).

## When a trace is not enough

An agent reports *"done."* But the API state is wrong, a tool was called twice, or the next run makes a different decision. A trace tells you **what** happened. It rarely gives you a safe way to reproduce **why**, change one variable, and determine whether a fix holds.

Reeprov is built around a different workflow.

<table>
<tr>
<td width="33%" valign="top">

**01 / CAPTURE THE EVIDENCE**

Record model, tool and retrieval boundaries with stable identities, content availability and execution outcomes.

</td>
<td width="33%" valign="top">

**02 / RECREATE THE FAILURE**

Re-execute compatible host logic against recorded responses. Refuse missing or changed evidence rather than silently inventing it.

</td>
<td width="33%" valign="top">

**03 / QUALIFY THE FIX**

Compare trajectories, inspect the first divergence, evaluate assertions and gate regressions before release.

</td>
</tr>
</table>

## The debugging loop

~~~mermaid
flowchart LR
    A["Agent execution"] --> B["Capture evidence"]
    B --> C["Inspect trajectory"]
    C --> D["Offline replay"]
    D --> E["Fork at checkpoint"]
    E --> F["Compare outcomes"]
    F --> G["Evaluate"]
    G --> H{"Regression gate"}
    H -->|"Pass"| I["Release evidence"]
    H -->|"Fail"| C
~~~

| Capability | What it gives you |
| :-- | :-- |
| **Boundary-aware capture** | Model, tool and retrieval events, canonical hashes, secret redaction and an inspectable timeline |
| **Offline replay** | Recorded boundary substitution with explicit match, divergence, block or unsupported outcomes |
| **Checkpoint-based forks** | Resume compatible host adapters from verified checkpoints with controlled state mutations |
| **Run comparison** | Aligned differences, first divergence and evidence-linked candidate comparisons |
| **Evaluation & regression gates** | Versioned checks, baseline comparisons and CI-friendly pass/fail evidence |
| **Persistent investigations** | Cases, hypotheses, pinned evidence references and resolution over canonical runs |
| **Studio · CLI · SDKs** | Visual investigation, scriptable workflows and TypeScript, Python or REST ingestion |

**Positioning:** Reeprov is not a model provider, agent orchestrator or hosted observability SaaS. It is an **evidence and verification layer** around agents you already run.

## Failure → fix: a reproducible example

The [Sprint 13 acceptance exercise](docs/testing/S13-acceptance.md) uses a **synthetic incident-triage agent** to test the full journey, not merely a dashboard mock-up.

<table>
<tr>
<td width="50%" valign="top">

**BASELINE / FAILED**

- Incident classified and deferred
- **1 / 5** evaluation assertions passed
- Original execution captured as replay evidence

</td>
<td width="50%" valign="top">

**CANDIDATE / VERIFIED IN TEST**

- Compatible host adapter resumed from checkpoint
- Changed policy produced a different action
- **5 / 5** evaluation assertions passed
- Comparison identified the meaningful divergence

</td>
</tr>
</table>

That acceptance also exercises changed-input replay, redacted-content partial verification, checkpoint persistence and blocked simulated side effects. **These results are synthetic and bounded.** They are not production success rates or evidence of universal agent reliability. [Inspect the methodology and results](docs/testing/S13-acceptance.md).

---

## Quick start

**Requires Node.js 22 and npm**, on Linux, macOS or Windows ([tested platforms and limits](docs/operations/support-and-limits.md)). The server is not on npm yet. Run it from source as below, or [build and install the package](docs/developer-guide.md). That guide goes from an empty machine to a blocked regression, and CI runs its commands.

~~~bash
git clone https://github.com/RaulMermans/Reeprov.git
cd Reeprov
npm ci
npm run dev
~~~

Open **http://localhost:3000/dashboard**. Default <code>personal_local</code> mode stays on loopback with no dashboard login.

**No external agent yet?** Load a deterministic example:

~~~bash
npm run reeprov -- demo setup
# Explore Projects, Runs, Compare, Evals and Regressions
npm run reeprov -- demo reset
~~~

To run a private Docker instance, configure distinct <code>REEPROV_ACCESS_KEY</code> and <code>REEPROV_INGEST_KEY</code> secrets, then execute <code>docker compose up -d</code>. The supplied Compose file binds to loopback by default. [Deployment guide](docs/DEPLOYMENT.md).

## Instrument your agent

Open **Connect Agent** in Studio (`/dashboard/connect`) or copy the snippets below. Create a project and copy the project-scoped ingest key. **Do not commit credentials.** Public demo never issues keys.

OpenTelemetry exporters can POST traces to `/v1/traces` with `x-reeprov-key` (see `docs/integrations/opentelemetry.md`). Telemetry is not replay.

Runnable examples: [Python](examples/connect/python-agent), [TypeScript](examples/connect/typescript-agent), [REST](examples/connect/http-agent), [official Node OTLP exporter](examples/connect/otel-node), [LangGraph](examples/connect/langgraph-agent), [OpenAI Agents](examples/connect/openai-agents-sdk). The adapters are for Python. Each method is tested from a clean install in CI: [what was proven](docs/testing/S27-acceptance.md).

~~~bash
# npm has 0.1.0-beta.1: capture only. Checkpoints, replay and forks need the package in this repository.
npm install @reeprov/client
~~~

~~~typescript
import { ReeprovClient } from "@reeprov/client";

const client = new ReeprovClient({
  url: process.env.REEPROV_URL ?? "http://127.0.0.1:3000",
  ingestKey: process.env.REEPROV_INGEST_KEY!,
  projectId: "incident-triage",
  workflowId: "triage-v1",
});

const run = await client.startRun({ summary: "Investigate incident INC-2041" });

await client.modelCallCompleted({
  run_id: run.run_id,
  provider: "anthropic",
  model: "example-model",
  prompt: "Classify this incident",
  response: { severity: "SEV3" },
});

await client.toolCallCompleted({
  run_id: run.run_id,
  tool_name: "tickets.create",
  arguments: { incident_id: "INC-2041" },
  output: { ticket_id: "T-2041" },
  permission_class: "external_side_effect",
});

await client.completeRun({
  run_id: run.run_id,
  summary: "Run captured for inspection",
});
~~~

*Illustrative data only.* Capture alone does **not** make arbitrary agent code replayable. Replay and fork require steps built around injectable host dependencies and a compatible host adapter; the runner executes on your machine rather than inside the Reeprov server. [Host adapter documentation](packages/client-typescript/README.md#acknowledgements-checkpoints-and-replay) · [External-agent acceptance](docs/testing/S13-acceptance.md).

<details>
<summary><strong>Python SDK and package availability</strong></summary>

The Python client supports evidence capture. PyPI has **0.1.0b1**, without checkpoints; the current version installs from this repository. The JavaScript/TypeScript host replay/fork runner does not execute Python host code.

~~~bash
pip install reeprov-client            # 0.1.0b1
pip install ./packages/client-python  # current version, from a checkout
~~~

[Python SDK guide](packages/client-python/README.md).

</details>

### Use the CLI

~~~bash
npm run reeprov -- --help
npm run reeprov -- projects list
npm run reeprov -- replay <run-id-or-path> --strict
npm run reeprov -- diff <run-a> <run-b> --first-divergence
npm run reeprov -- regression check <candidate-run-id> --baseline <baseline-id>
~~~

---

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/generated/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/generated/architecture-light.svg">
  <img src="docs/architecture/generated/architecture-light.svg" alt="Reeprov architecture: capture, canonical evidence, host-side replay and fork, evaluation, regression gates, and Studio." width="100%">
</picture>

*Generated with [Archify](https://github.com/tt-a1i/archify). [Download the interactive HTML](https://raw.githubusercontent.com/RaulMermans/Reeprov/main/docs/architecture/generated/architecture.html) to open locally · [Editable architecture definition](docs/architecture/architecture.archify.json).*

Reeprov records canonical evidence; compatible host adapters own re-execution. **Observing a trace does not recreate an entire operating environment.**

[System architecture](docs/ARCHITECTURE.md) · [Boundary model](docs/architecture/boundary-model.md) · [Replay](docs/architecture/offline-replay-runtime.md) · [Forking](docs/architecture/fork-runtime.md) · [Regression gates](docs/architecture/regression-gates.md)

## Privacy, operating modes & limits

| Mode | Intended use | Boundary |
| :-- | :-- | :-- |
| <code>personal_local</code> **(default)** | Individual workstation | Loopback only; no dashboard login |
| <code>self_hosted</code> | Private server / Docker | Password-protected Studio; operator-controlled network binding |
| <code>headless_ci</code> | Automated capture and checks | Ingest-key operation; no Studio required |

### Configuration reference

| Variable | Purpose |
| :-- | :-- |
| <code>REEPROV_MODE</code> | Select <code>personal_local</code>, <code>self_hosted</code>, or <code>headless_ci</code> |
| <code>REEPROV_HOME</code> | Local evidence and configuration root |
| <code>REEPROV_INGEST_KEY</code> | Agent SDK ingestion credential (legacy fallback: <code>AGENTPULSE_INGEST_KEY</code>) |
| <code>REEPROV_ACCESS_KEY</code> | Self-hosted Studio access secret; **use a different value from the ingest key** |
| <code>DATABASE_URL</code> | Persistent **Postgres** connection for production / multi-container self-hosting; leave unset for single-machine filesystem development |

**Local-first:** Reeprov does not operate a managed cloud service for your traces. Data stays in a store you control (local files by default, or an operator-managed Postgres instance in production).

> [!IMPORTANT]
> **Offline replay is not an OS sandbox.** Strict replay substitutes recorded outputs and intercepts known Node network and subprocess APIs. It does not guarantee zero egress from untrusted host code. Use a separately network-isolated process or container for stronger guarantees. Missing or redacted payloads may prevent full verification. [Replay safety model](docs/security/offline-replay-safety.md).

For private deployments, keep the access password distinct from the ingest key. [Capture/redaction](docs/security/capture-and-redaction.md) · [Security policy](SECURITY.md) · [Modes](docs/architecture/deployment-modes.md)

## Verified behavior

| Evidence | Scope |
| :-- | :-- |
| **Automated CI** | Rename and private-path audits, lint, typecheck, deterministic tests and Next.js production build |
| **Replay proofs** | Boundary divergence, side-effect blocking, checkpoint integrity and run differences |
| **Golden lifecycle** | An external agent process, a server killed and restarted, files and PostgreSQL: connect, capture, replay, fork, verify, gate ([Sprint 26](docs/testing/S26-acceptance.md)) |
| **Sprint 13 acceptance** | Synthetic external SDK run, strict host replay, resumed fork, evaluation, Docker persistence and Playwright walkthrough |
| **Research testbed** | Separate matched offline cross-agent verification study; **not** a production-effectiveness benchmark |

[![CI history](https://img.shields.io/badge/View-CI%20history-557f90)](https://github.com/RaulMermans/Reeprov/actions/workflows/ci.yml)
[Acceptance evidence](docs/testing/S13-acceptance.md) · [Replay proof](docs/testing/offline-replay-proof.md) · [Regression proof](docs/testing/regression-drift-proof.md)

<details>
<summary><strong>Research extension · KARMA POLICE</strong></summary>

The research testbed evaluates cross-agent claim verification and handoff inconsistencies. In a 16-scenario offline, post-freeze evaluation pack, the selected detector correctly classified **68 / 88** claims and detected **16 / 20** contradictions. This is a small, evaluator-controlled study—not independent blinded validation, live production deployment or a general capability benchmark.

[Methods, raw counts and limitations](docs/research/karma-police-h2-results.md).

</details>

### Reproduce the quality gates

~~~bash
npm ci
npm run ci
~~~

The standard CI pipeline runs without requiring live calls to external model providers.

---

## Status & documentation

**Public beta · local-first developer tooling.** Studio and CLI run from the repository; npm and PyPI carry only the older 0.1.0-beta.1 SDKs (capture without checkpoints); the current SDKs install from this repository. **Not independently reviewed for security yet**, and no outside developer has tested it yet: [what V1.0 waits for](docs/sprints/S35-v1-qualification.md#final-gate). No claim of universal replay support.

| Explore | Documentation |
| :-- | :-- |
| Maturity | [Capabilities and their evidence](docs/CAPABILITIES.md) · [Roadmap to V1.0](docs/ROADMAP.md) · [Known debt](docs/TECHNICAL_DEBT.md) |
| Product | [Studio navigation](docs/product/studio-navigation.md) · [Connect an agent](docs/product/connect-agent.md) |
| Engineering | [Architecture](docs/ARCHITECTURE.md) · [HTTP API](docs/api-reference.md) · [API stability](docs/architecture/api-stability.md) · [Data model](docs/DATA_MODEL.md) |
| Evidence | [Golden lifecycle and release matrix](docs/testing/S26-acceptance.md) · [Research](docs/research/karma-police-h2-results.md) |
| Operations | [Support and limits](docs/operations/support-and-limits.md) · [Upgrade and backup](docs/operations/migration-and-recovery.md) · [Deployment](docs/DEPLOYMENT.md) · [AgentPulse migration](docs/migration/agentpulse-to-reeprov.md) |
| Collaboration | [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Report a vulnerability](SECURITY.md) · [Security dossier](docs/security/security-dossier.md) |

<div align="center">

---

<img src="docs/assets/reeprov-icon.png" alt="Reeprov" width="32" />

<sub>REEPROV &nbsp; / &nbsp; CAPTURE WHAT HAPPENED. REPRODUCE WHAT MATTERS. VERIFY WHAT CHANGED.</sub>

<sub>Open source under <a href="LICENSE">Apache License 2.0</a>.</sub>

</div>
