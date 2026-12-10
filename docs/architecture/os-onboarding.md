# ADR: Unified Connect Agent onboarding

## Status

Accepted for Sprint 15.

## Context

Sprint 14 added `/dashboard/connect` as a method catalog plus a separate five-step wizard on the Agents page. Those two surfaces drifted (Python snippets vs SDK, framework overclaims).

## Decision

One implementation: `ConnectAgentWizard`.

- Page presentation on `/dashboard/connect`.
- Modal presentation from Agents / first launch.
- Method registry in `lib/studio/connectMethods.ts` is the source of install commands, availability, and examples.
- Capability profiles are derived from `computeCaptureReadiness`, never from declared frameworks.
- Public demo sets `demoMode` and never POSTs `/api/projects`.

External agents keep their runtime. Reeprov only ingests evidence.

## Consequences

- OTLP and native framework adapters can register later without a second wizard.
- Python host replay remains unsupported.
- Public gateway stays default-deny; Connect remains GET-only on the hosted demo.
