# Moody Blues MCP proxy

[Moody Blues](https://github.com/RaulMermans/moody-blues) puts a proxy between an agent and an MCP server, injects faults, and grades what the agent did next. Reeprov stores that evidence as a run and enforces the verdict in the release gate.

The bridge is push-only: Reeprov never calls Moody Blues, and neither needs the other to work. The exact format, limits and answers are in the [contract](moody-blues-contract.md). **Moody Blues has no release yet.** Reeprov is tested with the commit in [`producer.json`](../../examples/moody-blues/producer.json).

## Gate an agent

[`examples/moody-blues`](../../examples/moody-blues/README.md) is a complete project to copy. The steps are those of every [release gate in CI](ci-release-gate.md):

1. **As the owner, once:** create the project, a gate key, a suite and a released dataset. A check that asks for the verdict has `grader_config: { "evaluator_id": "moody_blues_proxy_oracle" }`.
2. **As the owner:** run a version that you trust on every case, and approve its runs as the baseline.
3. **In the pipeline:** run the agent through the proxy, export, and push with the project's ingest key.
4. **In the pipeline:** ask the gate with the gate key, and use its exit code.

For one session, step 3 is:

```bash
moody-blues proxy-export --ledger session.jsonl --claim "the agent's final message" --out bundle.json
```

```bash
moody-blues proxy-push --bundle bundle.json --url "$REEPROV_URL/api/v1/traces" --token-env REEPROV_INGEST_KEY
```

The run's id is `mbp_<project>_<the hex part of bundle_id>`. `proxy-push` does not print it.

## What the gate answers

| Verdict | `status` | Exit code | What it carries |
|---|---|---|---|
| `VIOLATION` | `FAIL` | 1 | One `CRITICAL` finding per violation, with its `call_ids` |
| `PASS` | `PASS`, if everything else passes too | 0 | `replay_fidelity.warnings` as advisory `warnings` |
| `INCONCLUSIVE` | `INCONCLUSIVE`, reason `EXTERNAL_VERDICT_OPEN` | 2 | "Review required", the open checks, the fidelity counts and warnings |
| No decision: wrong or revoked key, unknown run, server down | | 3 | The error code |

- The verdict counts for every candidate that has one, also when the suite does not ask for it.
- `PASS` only adds no objection: other checks can still fail the gate. It means that every check the agent was exposed to held, not that the task was done.
- With several cases, one `VIOLATION` refuses the release, whatever the others say.
- A run without a bundle, or whose verdict cannot be read, is never a pass.

## Which key does what

| Key | Who has it | What it can do |
|---|---|---|
| Project ingest key, `ree_live_…` | The step that runs Moody Blues | Record runs in its project. It cannot ask the gate, change suites, datasets, baselines or policies, or delete anything |
| Gate key, `ree_gate_…` | The step that asks the gate | Evaluate its project's runs and get a decision |
| Read key, `ree_read_…` | An application that shows results | See status, verdict source and decisions, without recorded content |
| `REEPROV_ACCESS_KEY` | The owner | Everything. **Never give it to a pipeline or to Moody Blues** |

Do not use a deployment-wide `REEPROV_INGEST_KEY`: it belongs to no project, and `proxy-push` cannot name one. The answer is then 400 `missing_project`.

## What the verdict is worth

It stays Moody Blues' assertion, unsigned. Reeprov checks that a bundle is consistent with itself, but does not grade the calls again, so whoever holds the ingest key can assert a verdict. `GET /api/runs/{id}/reliability` calls it `EXTERNAL_ASSERTION`, also after a gate has used it. A bundle does not say which revision of Moody Blues wrote it: if that matters, record it in your pipeline. [Trust model](../security/evidence-trust-model.md).

## Draft manifest for Moody Blues

```bash
curl -s -H "x-reeprov-key: $REEPROV_ACCESS_KEY" "$REEPROV_URL/api/integrations/$INTEGRATION_ID/blueprint?format=moody-blues-manifest" > manifest.json
```

`INTEGRATION_ID` is `project.integrationId` in the answer of `POST /api/projects`, or see `GET /api/integrations`. This is a convenience for the owner; Moody Blues can also draft one itself with `proxy-init`. It returns a `WorkflowManifest` with the tools seen in recent runs. `risk_class` follows only from MCP annotations, by the rules of `proxy-init`: `readOnlyHint: false` alone, contradictory hints, and no hints are all `unknown`. A tool name proves nothing. Every tool has `confirmed: false`, so `proxy-compile` refuses the draft until you have reviewed it.
