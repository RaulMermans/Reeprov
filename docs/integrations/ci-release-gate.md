# Block a release from CI

Your pipeline runs the agent on the cases of a dataset and asks a Reeprov server whether it may be released. You need no Studio and no change to Reeprov. A complete project to copy: [`examples/release-gate`](../../examples/release-gate/README.md).

## Set up once, as the owner

You need a [running server](../product/self-hosted-mode.md) that the pipeline can reach, and `REEPROV_ACCESS_KEY` on your own machine. **The pipeline never gets that key.**

1. Create the project: `POST /api/projects` with `id` and `name`. The answer holds its ingest key.
2. Issue a gate key: `reeprov credentials issue --project my-agent --role gate --label ci`.
3. Store the suite, `POST /api/evals/suites`, and the dataset, `POST /api/evals/datasets`, with your `project_id`.
4. Run a version that you trust on every case, and approve its runs: `POST /api/baselines`.

[`setup.mjs`](../../examples/release-gate/setup.mjs) does all four with plain HTTP.

| Key | The pipeline uses it to | It cannot |
| --- | --- | --- |
| `REEPROV_INGEST_KEY` | Record runs | Read, evaluate or decide |
| `REEPROV_GATE_KEY` | Read the dataset, evaluate, ask for a decision | Change a suite, dataset, policy or baseline; delete; see another project |

## In the pipeline

1. Read the cases: `GET /api/evals/datasets?id=…&version=…` with the gate key.
2. Run the agent once for each case, and record it with the SDK or REST. Write down `{"<case id>": "<run id>"}`.
3. Ask the gate.

In GitHub Actions:

```yaml
- uses: RaulMermans/Reeprov/integrations/ci@<commit>
  with:
    url: ${{ vars.REEPROV_URL }}
    gate-key: ${{ secrets.REEPROV_GATE_KEY }}
    baseline: ${{ vars.REEPROV_BASELINE }}
    cases: runs.json
    dataset: refund-cases@1
```

Anywhere else, copy [`reeprov-gate.mjs`](../../integrations/ci/reeprov-gate.mjs). It is one file without dependencies, tested with Node 22:

```bash
REEPROV_URL=https://reeprov.example.com REEPROV_GATE_KEY=… \
  node reeprov-gate.mjs --baseline "$BASELINE" --cases runs.json --dataset refund-cases@1 --output reeprov-gate.json
```

Without Node, send the same request yourself. **HTTP answers 200 for every decision, also a refusal**, so read `exit_code`:

```bash
curl -sS --fail-with-body -X POST "$REEPROV_URL/api/regressions/gate" \
  -H "x-reeprov-key: $REEPROV_GATE_KEY" -H "content-type: application/json" \
  -d '{"baseline_id":"…","case_runs":[{"case_id":"small-refund","run_id":"run_…"}]}' > reeprov-gate.json || exit 3
exit "$(jq -r '.exit_code // 3' reeprov-gate.json)"
```

## Read the answer

| Exit code | Do |
| --- | --- |
| 0 | Release |
| 1 | The agent got worse. Look at `failure_reasons` |
| 2 | Nobody knows. Look at `reason_codes`: usually a case has no run, or the versions differ |
| 3 | No decision. Look at the key, the address and the server |

Never turn 2 or 3 into a success, for example with `|| true`. All codes: [release gate](../evaluation/release-gate.md).

`reeprov-gate.json` holds the whole decision without any key. Upload it as an artifact. It can contain text from your runs, so treat it like a log. `gate_id` finds the decision again: `GET /api/regressions/gate?id=…`.

## Change what is measured

New cases need a new dataset version, and a baseline measured with it. Until then the gate answers `DATASET_MISMATCH`. That is intended: results of different cases say nothing about each other.

## Security

- Pull requests from forks do not get your secrets, so the gate cannot decide about them. Do not work around that with `pull_request_target`.
- Pin the action to a commit that you have looked at.
- `reeprov credentials revoke` takes effect with the next request.
- Whoever can change the pipeline can record made-up runs. Protect the workflow file as you protect the release.
