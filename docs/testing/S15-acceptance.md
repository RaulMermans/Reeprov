# Sprint 15 acceptance

## Unit / source

- `lib/studio/__tests__/onboarding.test.ts`
- `lib/studio/__tests__/osFoundation.test.ts`
- `tests/s15/connectIngest.route.test.ts`
- `scripts/cloud-demo-gateway.test.mjs`

## Browser

`npm run test:browser` (Playwright, Chromium). Requires `npm run build` first, or a running Studio on `PLAYWRIGHT_BASE_URL`.

CI job `browser` in `.github/workflows/ci.yml` is separate from `npm run ci` (no network-dependent tests in the default suite).

## Docker / Cloud Run

Follow `docs/CLOUD_RUN_DEMO.md`. Mutations remain 405/404 on the gateway.

## Public demo

Connect Agent is educational. `demoMode` never POSTs `/api/projects`. Sample key `ree_live_<not_issued_in_public_demo>`.
