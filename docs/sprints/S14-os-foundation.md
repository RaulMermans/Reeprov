# Sprint 14 — Reeprov OS Foundation

## 1. Executive summary

Reeprov Studio now runs inside a persistent OS shell: sidebar domains, command palette, status bar, dark/light theme, and a metadata inspector. Overview is debugging-first. Connect Agent documents real SDK/REST paths. Replay, eval, regression, and the execution canvas are unchanged engines, wrapped not rewritten. Public demo allowlists the new read routes only.

**Verdict: OS_SHELL_IMPLEMENTED.** Local unit/type/lint/gateway tests pass. Production Cloud Run is **not** verified in this sprint.

## 2. Starting branch and canonical base SHA

- Implementation branch: `sprint/14-reeprov-os-foundation`
- Canonical `origin/main`: `7cea4d352d42193371ddb97b92047ad1d27ce9ef`
- Prior uncommitted `research/h3-final-paper` work: `stash@{0}` plus `/tmp/reeprov-sprint14-preserve` (not discarded)

## 3. Baseline architecture and discovered issues

- Top nav + `max-w-7xl` dashboard; Overview was integration-pulse first.
- Projects, runs, compare, evals, regressions already existed.
- Connect wizard existed; Python README and wizard disagree with Sprint 13 on PyPI — Connect Agent follows in-repo install instructions.
- Public gateway was default-deny; new OS routes had to be allowlisted explicitly.
- No Playwright in first-party CI.

## 4. Implemented product architecture

Reeprov OS chrome → existing pages → existing APIs → canonical evidence → existing debugging engine.

## 5. Before/after route mapping

See `docs/product/os-routes.md`. `/dashboard/projects` remains. `/dashboard/agents` aliases it.

## 6. Files added

- `components/os/*`, `lib/studio/*`, `app/dashboard/{agents,connect,replay,investigations}/page.tsx`
- Docs under `docs/architecture/os-shell.md`, `docs/product/os-*.md`, this report

## 7. Design system

`app/globals.css` `--os-*` tokens; dark default; light via `reeprov.os.theme`. Legacy slate utilities remapped on `.os-legacy-page` in dark mode.

## 8. Capabilities preserved

Run canvas, Node/Canvas inspectors, compare, evals, regressions, replay/fork APIs, private unlock, scanner/tools.

## 9. Connect Agent

Verified: `@reeprov/client`, REST ingest. Python: `pip install ./packages/client-python`; host replay unsupported. OTLP/adapters/webhooks planned. No public credentials.

## 10. Public/private modes

- Public: `hosted_demo` banner, hidden mutations, Connect is educational.
- Private: unlock flow unchanged.
- Gateway: GET-only allowlist includes `/dashboard/agents|connect|replay|investigations`.

## 11. Tests

Vitest: 2081 passed, 1 skipped (full suite at implementation time). Lint clean. Typecheck clean.

## 12. Browser acceptance

Not CI-automated. See `docs/testing/S14-acceptance.md`.

## 13. Docker / Cloud Run

Not run in this pass. Follow `docs/CLOUD_RUN_DEMO.md`.

## 14. Performance

No new graph library. Overview fetches projects + 40 runs + comparisons. Inspector loads one run by URL. Bundle size not compared to baseline in this pass.

## 15. Accessibility

Visible `:focus-visible`, command palette dialog, inspector close control. Full a11y audit not done.

## 16. Screenshots

Not committed (would be local evidence). Capture from a running Studio.

## 17. Known issues

- Dark theme on leftover proof-layer pages is a CSS remap, not a full restyle.
- Investigations are filtered runs, not stored cases.
- Auto-open inspector on run detail shows metadata, not canvas node payloads.
- Python PyPI vs repo README mismatch documented, not resolved.

## 18. Rollback

`git switch main` and deploy previous image. New routes 404 on old gateway until allowlist is present — keep them together.

## 19. Commit / PR

Filled at publish time.

## 20. Sprint 15

Universal Agent Connectivity: real onboarding orchestration, adapter stubs without fake replay, credential issuance only in private mode.
