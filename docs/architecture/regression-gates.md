# Regression gates

The contract, with statuses, exit codes, reasons and policy, is [docs/evaluation/release-gate.md](../evaluation/release-gate.md). This page says where the code is.

| Step | Code |
| --- | --- |
| Entry for HTTP, command line and Studio | `decideRelease` in `lib/core/regression/releaseGate.ts` |
| Load, check and grade both sides | `releaseGate.ts`, with `lib/core/evals/runner.ts` |
| Compare case by case | `lib/core/regression/detector.ts` |
| Decide | `RegressionGateEngine` in `lib/core/regression/gate.ts` |
| Approve and revoke baselines | `lib/core/regression/baseline.ts` |
| Client for pipelines, without rules of its own | `integrations/ci/` |

## Order of the checks

1. Is the baseline valid, and is its evidence unchanged? Same suite and dataset? If not: `NOT_COMPARABLE`.
2. Did the candidate get worse in something that both sides measured? If so: `FAIL`.
3. Is anything unmeasured? If so: `INCONCLUSIVE`.
4. Otherwise `PASS` or `WARN`.

A refusal comes before a gap: a candidate that failed a case is refused, even if another case has no run. Rates are compared only over checks that both sides have.

## Moody Blues verdicts

A candidate made from a [proxy evidence bundle](../integrations/moody-blues-mcp-proxy.md) is held to its verdict, whether or not the suite asks for it: `VIOLATION` is `FAIL` (exit 1), `INCONCLUSIVE` is `INCONCLUSIVE` (exit 2), and `PASS` adds its warnings as notes. With one run per case, one violation refuses the release, and an open verdict in another case is still named (`EXTERNAL_VERDICT_OPEN`).
