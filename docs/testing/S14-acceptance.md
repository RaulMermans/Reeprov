# Sprint 14 acceptance

## Unit / source tests

`lib/studio/__tests__/osFoundation.test.ts`, updated `components/layout/__tests__/navRoutes.test.ts`, `scripts/cloud-demo-gateway.test.mjs`.

## Browser scenarios (A–O)

Playwright is not a first-party CI dependency in this repository. Scenarios A–O require a running Studio (or Cloud Run demo) and are **not production-verified** by this sprint unless marked below.

| ID | Scenario | Status in this change |
| --- | --- | --- |
| A | Public dashboard without password | Gateway + hosted_demo session (mock-tested via gateway; production not verified here) |
| B | Agent → recorded execution | Implemented routes |
| C | Graph node inspector | Existing canvas inspector preserved |
| D | Saved comparison | Replay Lab + compare route |
| E | Eval / regression | Existing pages in shell |
| F | Connect Agent supported method | Implemented; no public credentials |
| G | Command palette | Implemented (⌘K) |
| H | Theme reload | localStorage `reeprov.os.theme` |
| I | Private auth | DashboardShell unlock unchanged |
| J | Public mutations blocked | Gateway still 405/404 |
| K | Tracking params | Existing gateway strip |
| L | Back/forward/deep links | App Router + aliases |
| M | Empty/error | Overview/investigations empty states |
| N | Narrow layout | CSS collapses crumbs/sidebar |
| O | New public routes | Gateway allowlist |

## Docker / Cloud Run

Not run as part of the initial implementation pass. Use `docs/CLOUD_RUN_DEMO.md`. Do not treat a green local `npm test` as production verification.
