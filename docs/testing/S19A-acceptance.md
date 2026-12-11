# Sprint 19A — evidence and verification integrity

## Corrections

- Host experiments require a correlation nonce. Missing or incorrect nonces are rejected.
- Candidate association checks project, baseline, checkpoint, mutation identity, adapter, experiment binding, and nonce reuse.
- Independently captured candidates are stored as `descriptive` and cannot claim controlled verification.
- Verification records fingerprint executions, comparison, evaluations, suite version, experiment spec, replay/fork, regression refs, and policy.
- Verified decisions include explicit scope limitations.
- `verifyExperiment` cannot skip comparison/evaluation or run on cancelled/failed experiments.
- Legacy verified records without current engine fingerprints require revalidation; history is not rewritten.
- Demo comparison is now failure baseline vs success candidate so investigation references resolve.

## Commands

```bash
npx vitest run tests/s19 tests/s18 tests/s17
```
