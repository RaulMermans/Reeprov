# Sprint 19 completion

**Verdict:** `RELEASE_CANDIDATE_PARTIALLY_QUALIFIED`

Canonical start: `d6b481f5279e25adcf9d229373513f098c8d5042`  
Worktree: `/home/raul-mermans/Desktop/Reeprov-sprint-19`  
Branch: `sprint/19-public-beta`  
Research stash and `research/h3-final-paper` were not touched.

## Why not PUBLIC_BETA_QUALIFIED

GitHub Actions on the PR is not a release gate for this pass. Package publish, GitHub Release, and Cloud Run deploy remain unauthorized. Hosted demo image was built locally (`Dockerfile` / `Dockerfile.cloud-demo`) but not pushed.

## R01–R58 (honest)

| ID | Outcome |
|---|---|
| R01 Latest main | Verified `d6b481f` |
| R02 Research preservation | Untouched |
| R03–R08 Correlation / mutation / checkpoint / provenance / stale / lifecycle | Unit verified (`tests/s19`, `tests/s18`) |
| R09–R11 SDKs/REST | Prior qualification |
| R12 Official OTLP | Node exporter HTTP-qualified; Python official exporter HTTP-qualified locally (`tests/s19/framework.http.test.ts`) |
| R13–R14 LangGraph / OpenAI Agents | Local HTTP qualification with installed packages; still experimental in default GitHub CI |
| R15–R16 Artifact / webhook | Unit verified |
| R17 External IRIS | Assessed, not live-instrumented |
| R18–R20 Browser Connect/inspection/investigation | Playwright `tests/browser` including `s19-product.spec.ts` |
| R21–R27 Experiment workflow | S18 qualification + S19 negatives; demo evidence `docs/testing/s19-incident-triage-demo.json` |
| R28 Restart | New Node process reopens investigation (`tests/s19/restart.test.ts`) |
| R29 Postgres | Live migrate/persist/version conflict on local `reeprov-s19-pg:55432` (`tests/s19/postgres.test.ts`) |
| R32–R35 Public demo | Comparison seed fixed; Docker images built locally, not deployed |
| R39–R43 CI / packaging | GitHub CI not a gate this pass; no npm/PyPI |
| R44–R48 Security/perf/a11y | Light: no public keys, Tab reaches a control, five viewports checked for overflow |
| R49 README | Live demo + in-repo SDK; screenshots under `docs/sprints/s19-screenshots/` |
| R50–R58 Remaining | Publish/deploy still separately authorized |

## Commands run (local)

```bash
npx vitest run tests/s19 tests/s18/qualification.test.ts
npm run build
npx playwright test tests/browser/s19-product.spec.ts tests/browser/connect-agent.spec.ts tests/browser/os-onboarding.spec.ts
docker build -t reeprov:s19 -f Dockerfile .
docker build -t reeprov:s19-demo -f Dockerfile.cloud-demo .
```
