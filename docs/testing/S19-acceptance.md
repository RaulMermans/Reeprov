# Sprint 19 completion

**Verdict:** `RELEASE_CANDIDATE_PARTIALLY_QUALIFIED`

Canonical start: `d6b481f5279e25adcf9d229373513f098c8d5042`  
Worktree: `/home/raul-mermans/Desktop/Reeprov-sprint-19`  
Branch: `sprint/19-public-beta`  
Research stash and `research/h3-final-paper` were not touched.

## Why not PUBLIC_BETA_QUALIFIED

Required release gates still open: general CI on GitHub, browser acceptance, hosted Docker rebuild, PostgreSQL live concurrency, LangGraph/OpenAI HTTP qualification, clean-environment quickstart, screenshots, package publish.

## R01–R58 (honest)

| ID | Outcome |
|---|---|
| R01 Latest main | Verified `d6b481f` |
| R02 Research preservation | Untouched |
| R03–R08 Correlation / mutation / checkpoint / provenance / stale / lifecycle | Unit verified (`tests/s19`, `tests/s18`) |
| R09–R11 SDKs/REST | Prior qualification; not re-run as three-agent HTTP this pass |
| R12 Official OTLP | Node exporter HTTP-qualified; Python example only |
| R13–R14 LangGraph / OpenAI Agents | Accurately experimental |
| R15–R16 Artifact / webhook | Unit verified |
| R17 External IRIS | Assessed, not live-instrumented |
| R18–R20 Browser Connect/inspection/investigation | Not re-run |
| R21–R27 Experiment workflow | S18 qualification + S19 negatives |
| R28 Restart | S18 spawn probe only, not full app process |
| R29 Postgres | Not advertised as qualified |
| R32–R35 Public demo | Comparison seed fixed; hosted image not rebuilt |
| R39–R43 CI / packaging | Not claimed |
| R44–R48 Security/perf/a11y | Not completed |
| R49 README | Updated; screenshots still existing hero SVG |
| R50–R58 Remaining | Incomplete or separately authorized |

## Commands run

```bash
npx vitest run tests/s19 tests/s18/experiment.test.ts tests/s18/integrity.test.ts tests/s18/fingerprint.test.ts tests/s18/qualification.test.ts tests/s16/import.test.ts lib/studio/__tests__/onboarding.test.ts
```
