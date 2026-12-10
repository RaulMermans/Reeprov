# Sprint 15 — Universal Agent Connectivity & Developer Experience

## 1. Executive summary

Reeprov now has one Connect Agent onboarding flow. Developers identify an agent, receive a project-scoped ingest key, instrument with the real TypeScript SDK, Python SDK (in-repo install), or REST, and complete onboarding only after a persisted execution exists. Capability profiles stay evidence-backed. Public demo walks through the same UI without issuing credentials.

**Verdict: CONNECT_ONBOARDING_IMPLEMENTED.** Unit and ingest-route tests pass. Browser/CI and production Cloud Run are verified only when those jobs complete.

## 2. Starting branch and canonical base SHA

- Implementation branch: `sprint/15-universal-agent-connectivity`
- Canonical `origin/main` at start: `9d352b5f2cd6d0eb4ad3d669f25eda579e7bd695` (PR #45 merge)
- Worktree: repository root (clean before branch)
- Not stacked on `sprint/14-reeprov-os-foundation`

## 3. Research stash and worktree preservation

- `stash@{0}`: `pre-sprint-14 preserve: research/h3-final-paper uncommitted (rename-audit + fixtures)` — not popped, dropped, or applied
- `/tmp/reeprov-sprint14-preserve` — not modified
- Other local worktree on `chore/next-security-upgrade` left untouched

## 4. Existing integration architecture inventory

| Area | Status |
| --- | --- |
| ConnectAgentWizard | Implemented; Sprint 15 is now canonical |
| `/dashboard/connect` catalog | Merged into the same wizard |
| TypeScript SDK `@reeprov/client` | Implemented; npm badge exists; this sprint did not re-verify registry install |
| Python SDK `reeprov-client` | Implemented; **not on PyPI**; in-repo pip |
| REST ingest | Implemented and route-tested |
| Project-scoped ingest keys | Implemented; rotate/revoke now also on `/api/projects/:id/ingest-key` |
| Capture readiness | Implemented |
| OS capability badges | Implemented; now richer evidence fields |
| OTLP | Planned |
| Native framework adapters | Compatible, unverified |
| Playwright | Added; CI job separate from `npm run ci` |
| Hosted Cloud Run | Not production-verified in this pass |

## 5. Before/after onboarding architecture

Before: method catalog page + modal wizard with urllib Python snippet and unbounded polling.

After: one wizard (page or modal), registry-driven snippets, 90s bounded poll, demo mode, capability panel after first run.

## 6. Canonical wizard implementation

`components/projects/ConnectAgentWizard.tsx`. Entry: OS toolbar, `/dashboard/connect`, Agents, first launch, command palette (`/dashboard/connect`).

## 7. Integration method registry

`lib/studio/connectMethods.ts` + `FRAMEWORK_COMPATIBILITY`.

## 8. Identity and credential model

Unchanged: Project ↔ integration ↔ hashed ingest key. Studio operator auth is separate. Ingest keys do not grant dashboard, replay, or cross-project ingest. Raw keys are React state only and cleared on close. Not written to localStorage.

## 9–11. Integration evidence

- TypeScript/Python: SDK `validateConfiguration` / `validate_configuration`; examples under `examples/connect/`
- REST: `tests/s15/connectIngest.route.test.ts` persists start/boundary/complete/fail through real route handlers
- Live `npm install @reeprov/client` in a clean environment: **unverified in this pass**
- Live Python/TS example against a running Studio: **run locally to qualify**; route tests are integration-verified

## 12. Capability profile

`lib/studio/capabilityProfile.ts`: evidence references, missing prerequisites, next step, provenance. Observation ≠ replay. Checkpoint id ≠ restore.

## 13. Diagnostics

`lib/studio/connectionLifecycle.ts` + `docs/product/connection-diagnostics.md`.

## 14. SDK compatibility changes

Additive: `validateConfiguration()` / `validate_configuration()`. Fail-open default unchanged.

## 15. Files

Added: registry helpers, wizard rewrite, ingest-key route, connect examples, Playwright, docs/sprints/S15*, ADR.

## 16. Browser acceptance

`npm run test:browser`. CI job `browser`. **Local Chromium install blocked** on this host (`Playwright does not support chromium on ubuntu26.04-x64`). CI `ubuntu-latest` is the intended runner. Not browser-verified locally.

## 17. Security

Gateway still GET-only. Demo wizard does not POST. New rotate/revoke route is `DASHBOARD_WRITE`. Next.js not upgraded (Sprint 14 already adjusted).

## 18. General regression

`npx vitest run`: 2095 passed, 1 skipped. Lint and typecheck clean. `next build --webpack` succeeded. Rename audit passed (746 approved legacy hits). Private-path audit passed.

## 19. Docker

Not run in the implementation pass unless listed below. Use `docs/CLOUD_RUN_DEMO.md`.

## 20–21. Measurements

Not claimed. Targets remain <2 min documented quickstart / <5 min existing agent. Measure when running the examples against a live Studio.

## 22. Screenshots

`docs/sprints/s15-screenshots/` when Playwright runs.

## 23. Known limitations

- Python host replay unsupported
- OTLP/framework adapters not implemented
- PyPI unpublished
- Public demo cannot complete a live connection
- Browser tests need a production build
- Docker smoke not claimed unless executed

## 24. Rollback

`git switch main`. New ingest-key route 404s on old images. Gateway query keys `wizard|demo|step` are additive.

## 25. Final commit SHA and PR

- Commit: `4d7c660`
- PR: https://github.com/RaulMermans/Reeprov/pull/48
- Not merged. Production not deployed.

## 26. Recommended Sprint 16

OTLP receiver, framework adapters, artifact import, verified LangGraph/CrewAI paths without fake native claims.
