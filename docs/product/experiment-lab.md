# Evaluation campaigns in Studio

`/dashboard/campaigns`. Called Experiment Lab before Sprint 32; `/dashboard/experiments` redirects there.

A campaign runs several variants of an agent over the same cases and compares pass rate, cost and time. You see the plan before anything runs, the budget, every trial, and a recommendation.

- A recommendation releases nothing. The [release gate](../evaluation/release-gate.md) decides that.
- With one trial for each variant, the result says that repeatability is unknown.
- To test one change against one failure, use an [investigation](../architecture/experimentation.md).

Maturity: `experiment-batches` in [capabilities](../CAPABILITIES.md). How it runs: [runtime](../architecture/experiment-runtime.md).
