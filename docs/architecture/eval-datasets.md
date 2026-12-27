# Evaluation datasets

The contract is [docs/evaluation/datasets.md](../evaluation/datasets.md).

| | |
| --- | --- |
| Contracts | `lib/core/contracts/evalDefinitions.ts` |
| Storage and versions | `lib/core/evals/persistence.ts` |
| Evaluation of a dataset | `evaluateDataset` in `lib/core/evals/runner.ts` |
| Curation of a failed run | `RegressionCaseCuration` in `lib/core/regression/curation.ts`. It adds to a draft, never to a released version |
