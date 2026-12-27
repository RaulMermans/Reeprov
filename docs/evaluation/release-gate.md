# Release gate

One question: may this version of an agent be released? The candidate is measured with the suite and the dataset of an approved baseline, and the server answers. Studio, the command line, HTTP and the GitHub action all call the same function, `decideRelease` in [`releaseGate.ts`](../../lib/core/regression/releaseGate.ts).

To add it to a pipeline: [CI guide](../integrations/ci-release-gate.md).

## Answers

| Status | Exit code | Meaning |
| --- | --- | --- |
| `PASS`, `WARN` | 0 | Everything required was measured, and nothing got worse than the policy allows. `WARN` adds something to look at |
| `FAIL` | 1 | Measured, and refused |
| `INCONCLUSIVE` | 2 | The candidate could not be judged |
| `NOT_COMPARABLE` | 2 | There is nothing valid to compare it with |
| No decision | 3 | The gate gave no answer: key, request, network or server |

**Only exit code 0 may release.** 1 says that the agent is worse. 2 and 3 say that nobody knows.

`failure_reasons` is text for people. `reason_codes` is for programs:

| Status | Codes |
| --- | --- |
| `FAIL` | `REGRESSION`, `CRITICAL_FAILURE`, `SUITE_NOT_PASSED` |
| `INCONCLUSIVE` | `MISSING_EVIDENCE` (a case without a run, or a check without its evidence), `UNFINISHED_EXECUTION`, `EVALUATOR_ERROR` (a check could not run), `EVIDENCE_CORRUPTED`, `UNSUPPORTED_CAPABILITY` (a replay is required, and the recording cannot be replayed), `INSUFFICIENT_TRIALS`, `EXTERNAL_VERDICT_OPEN` |
| `NOT_COMPARABLE` | `BASELINE_UNUSABLE` (revoked, superseded, of another project, or approved without bound evidence), `EVIDENCE_CHANGED`, `EVIDENCE_CORRUPTED` (of the baseline), `SUITE_MISMATCH`, `DATASET_MISMATCH`, `DATASET_UNUSABLE` |

A key that is missing, wrong or revoked gives 401. One that may not ask gives 403. A baseline of another project is a 404, as if it did not exist. None of them is a decision.

## What a decision stores

`bindings` names everything that the decision was made from, each with a fingerprint: the runs of candidate and baseline, the evaluation, the suite, the dataset, the policy, required replays, and where a fork came from.

- The same input again finds the first decision. A pipeline can repeat the step.
- `GET /api/regressions/gate?id=…` checks the bindings again. If evidence changed since, `current` is `false` and `authorizes_release` is `false`.
- Evaluation, decision and report are stored in one transaction. A server that dies in between stores none of them.

## Baselines

The owner approves a baseline with `POST /api/baselines`. It names runs, a suite version and, for a dataset, one run for each case. Its fingerprints are taken at that moment.

A gate looks for what got **worse**. A failure that the baseline already has does not block, unless the policy says `require_suite_pass`. Approve only runs that pass.

Baselines from before Sprint 32 have no fingerprints. They answer `BASELINE_UNUSABLE`: approve a new one.

## Policy

Without one, `default_release_policy@1` applies: no regression, no failed critical check, every case covered. The owner stores others with `POST /api/regressions/policies`. A stored version never changes, and an unknown policy is an error, never the default.

| Field | Effect |
| --- | --- |
| `require_suite_pass` | The candidate must pass the whole suite, whatever the baseline did |
| `required_replay` | `VERIFIED`: every run needs a replay that matched. `SIGNED`: and a signature that still counts |
| `minimum_case_coverage`, `minimum_trials`, `thresholds` | How much must be measured, and how much worse is accepted |

## What it does not say

- A `PASS` holds for these cases and these checks. It does not say that the agent is correct.
- `candidate_ref`, such as a commit, is what the caller said. Reeprov does not check it.
- The runs come from whoever holds the ingest key. See the [trust model](../security/evidence-trust-model.md).
- A Moody Blues verdict can block a release. It stays somebody else's assertion.
