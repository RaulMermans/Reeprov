# Moody Blues MCP proxy

[Moody Blues](https://github.com/RaulMermans/moody-blues) puts a proxy between an agent and an MCP server, injects faults, and grades what the agent did next. Reeprov stores that evidence as a run and enforces the verdict in the release gate.

The bridge is push-only: Reeprov never calls Moody Blues.

## Try it locally

**Terminal 1**, in the Reeprov checkout:

```bash
npm run dev
```

**Terminal 2**, in the Reeprov checkout. Create a project, and keep its ingest key in the shell:

```bash
export REEPROV_INGEST_KEY=$(curl -s http://127.0.0.1:3000/api/projects -H 'content-type: application/json' -d '{"id":"mcp-demo","name":"MCP demo"}' | node -p 'JSON.parse(fs.readFileSync(0)).rawIngestKey')
```

The key is shown once. For an existing project, `POST /api/projects/<id>/ingest-key` makes a new one and revokes the old.

In the same terminal, in the Moody Blues checkout, export a recorded proxy session and push it:

```bash
uv run moody-blues proxy-export --ledger session.jsonl --claim "the agent's final message" --out bundle.json
```

```bash
uv run moody-blues proxy-push --bundle bundle.json --url http://127.0.0.1:3000/api/v1/traces --token-env REEPROV_INGEST_KEY
```

The run is at `http://127.0.0.1:3000/dashboard/runs`. Its id is `mbp_<project>_<the hex part of bundle_id>`:

```bash
export RUN_ID=mbp_mcp-demo_$(node -p 'JSON.parse(fs.readFileSync("bundle.json")).bundle_id.slice(5)')
```

## Gate it

Once per project, create a suite that asks for the verdict, and a baseline that uses it:

```bash
curl -s http://127.0.0.1:3000/api/evals/suites -H 'content-type: application/json' -d '{"suite_id":"mcp-proxy","name":"MCP proxy verdict","version":1,"pass_policy":{},"definitions":[{"eval_definition_id":"moody-blues-verdict","name":"Moody Blues verdict","family":"trajectory","version":1,"target_scope":"RUN","grader_type":"deterministic","grader_config":{"evaluator_id":"moody_blues_proxy_oracle"},"created_at":"2026-12-24T00:00:00Z","content_hash":"moody-blues-verdict-v1"}]}'
```

```bash
export BASELINE_ID=$(curl -s http://127.0.0.1:3000/api/baselines -H 'content-type: application/json' -d '{"project_id":"mcp-demo","eval_suite_id":"mcp-proxy","eval_suite_version":1}' | node -p 'JSON.parse(fs.readFileSync(0)).baseline.baseline_id')
```

Then, for each run:

```bash
curl -s http://127.0.0.1:3000/api/regressions/gate -H 'content-type: application/json' -d "{\"baseline_id\":\"$BASELINE_ID\",\"candidate_run_id\":\"$RUN_ID\"}" | node -p 'const g = JSON.parse(fs.readFileSync(0)); [g.status, g.exit_code, g.gateResult.failure_reasons, g.gateResult.warnings]'
```

The endpoint answers HTTP 200 whatever the result, so CI must read `exit_code`. In the Reeprov checkout, `npm run reeprov -- gate "$RUN_ID" --baseline "$BASELINE_ID"` exits with it.

| Verdict | `status` | `exit_code` | What it carries |
|---|---|---|---|
| `VIOLATION` | `FAIL` | 1 | One `CRITICAL` finding per violation, with its `call_ids` |
| `PASS` | `PASS` | 0 | `replay_fidelity.warnings` as advisory `warnings` |
| `INCONCLUSIVE` | `INCONCLUSIVE` | 2 | "Review required", the open checks, the fidelity counts and warnings |

- The verdict counts for every candidate that has one, also when the suite does not ask for it.
- `INCONCLUSIVE` is never `WARN`, because `WARN` exits 0. A real regression in another evaluator still makes it `FAIL`.
- `PASS` only adds no objection: other evaluators can still fail the gate. It means that every check the agent was exposed to held, not that the task was done.
- A run that came from a bundle but has no readable verdict is `INCONCLUSIVE`.

## Authentication

`proxy-push` sends `Authorization: Bearer <key>`, which Reeprov accepts next to `x-reeprov-key` and the older header names.

Use a **project** key (`ree_live_…`). The deployment-wide `REEPROV_INGEST_KEY` of a server belongs to no project, so it also needs an `x-reeprov-project-id` header, which `proxy-push` cannot send. The answer is then 400 `missing_project`.

## What is accepted

`POST /api/v1/traces` and `POST /api/ingest/import` recognize `schema_version: "moody_blues.proxy_evidence.v1"`. Everything else on those routes works as before. The import route takes at most 2 MB, the traces route 4 MB, and a bundle at most 1000 calls.

| Answer | When |
|---|---|
| 201 | Stored |
| 200, `duplicate: true` | This `bundle_id` was already stored. Nothing was added |
| 409 `bundle_id_conflict` | This `bundle_id` was stored with other content. The stored run is unchanged |
| 422 `raw_payload_refused` | A cassette, or anything marked as unredacted, at any depth |
| 422 `invalid_proxy_evidence` | Not the exact v1 contract, or a verdict that contradicts its own checks or ledger |
| 503 `persistence_failed` | Stored in part. Push the same bundle again to complete it |

Every export gets a new `bundle_id`. Exporting one session again, for instance with another `--claim`, therefore gives a second run. Its `lineage.root_run_id` and the `linked_run_id` in the answer name the first run of that session. It has no `parent_run_id`, because nothing was forked.

## What is stored

- One run per bundle, with `provenance.metadata.source` = `moody-blues-mcp-proxy`, the execution mode, target, bundle, session and fault plan.
- One `tool_call_completed` or `tool_call_failed` event per call, in ledger order, with every field of the call in its `metadata`. The canary token of an injection is not kept, only its tool name.
- The full verdict in `evidence.verification_events`, a review with the checks and findings, and eval results for the issues view.

The verdict is stored as `authority: "asserted"`. Reeprov checks that it is consistent, but does not grade the calls again, so whoever holds the ingest key can assert a verdict.

## Draft manifest for Moody Blues

```bash
curl -s "http://127.0.0.1:3000/api/integrations/$INTEGRATION_ID/blueprint?format=moody-blues-manifest" > manifest.json
```

`INTEGRATION_ID` is `project.integrationId` in the answer of `POST /api/projects`, or see `GET /api/integrations`. This returns a `WorkflowManifest` with the tools seen in recent runs. `risk_class` follows only from MCP annotations, by the rules of `proxy-init`: `readOnlyHint: false` alone, contradictory hints, and no hints are all `unknown`. A tool name proves nothing. Every tool has `confirmed: false`, so you must review the draft before Moody Blues will compile a plan from it.
