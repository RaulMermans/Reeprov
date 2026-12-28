# HTTP API

Everything that a project key opens, in API version 1. A test compares this list with the frozen contract. Examples of requests that keep working: [`http-requests.json`](contracts/http-requests.json). What is promised: [API stability](architecture/api-stability.md).

Send `x-reeprov-key` with every request, and `content-type: application/json` with a body. Names may be `snake_case`; a boundary may also use camelCase.

| Key | Prefix | For |
| --- | --- | --- |
| Ingest | `ree_live_` | The agent. Writes to one project, reads nothing |
| Read | `ree_read_` | An application that shows results |
| Runner | `ree_run_` | The machine that replays |
| Gate | `ree_gate_` | The CI pipeline |

"Content" means that a read or gate key was issued with `--content`. [All permissions](architecture/access-control.md)

## Record: ingest key

| Request | Body | Answer |
| --- | --- | --- |
| `POST /api/runs/start` | `project_id`, `project_name`, `workflow_id`, optional `run_id`, `summary`, `agent_id`, `capture_policy` | 201 with `run_id`. The same run again: 200 |
| `POST /api/traces/boundaries` | `boundaries`: model, tool and retrieval calls with input and output | 200, 207 or 422, with a result for each record |
| `POST /api/traces/events` | `events` | 200 with `accepted`, `rejected`, `errors` |
| `POST /api/runs/{runId}/checkpoints` | State, its hash, and the position in the run | A result with a status |
| `POST /api/runs/complete` | `run_id`, `summary`, `output` | 200 |
| `POST /api/runs/fail` | `run_id`, `error_summary`, `error_type` | 200 |
| `POST /api/v1/traces`, also `/v1/traces` | OTLP over HTTP | As OpenTelemetry asks |
| `POST /api/ingest/import` | An artifact made by another tool | [Artifact import](integrations/artifact-import.md) |

**Look into the answer, not only at the status.** A batch can be accepted in part. Send your own ids (`run_id`, `boundary_id`, `event_id`): a repeated request is then stored once.

## Read: read, runner or gate key

| Request | Gives | Needs content |
| --- | --- | --- |
| `GET /api/contracts` | Versions of the server, and the routes for project keys | No |
| `GET /api/runs` | Runs of the project | No |
| `GET /api/runs/{runId}/reliability` | State of the evidence, evaluations, replays, decisions, and who produced what | No |
| `GET /api/runs/{runId}/replay-eligibility` | Whether and from where it can be replayed | No |
| `GET /api/runs/{runId}` | The run with its events | Yes |
| `GET /api/runs/{runId}/canonical` | Everything that was recorded. `?content=inline` includes large payloads | Yes |
| `GET /api/runs/{runId}/checkpoints` | Checkpoints, and whether each can be restored | Yes |
| `GET /api/runs/{runId}/replays` | Uploaded replays | Yes |
| `GET /api/evals/suites`, `GET /api/evals/datasets` | Suites and datasets. Cases only for a gate key | No |
| `GET /api/evals/runs/{runId}` | The evaluations of a run | No |
| `GET /api/baselines` | Approved baselines | No |
| `GET /api/regressions/policies` | Gate policies | No |
| `GET /api/regressions/gate` | Decisions, by `baseline_id` or `id` | No |

## Evaluate and decide: gate key

| Request | Body | Answer |
| --- | --- | --- |
| `POST /api/evals/runs` | `suite_id`, `suite_version`, and `run_id` or `dataset_id`, `dataset_version`, `case_runs` | 201 with the evaluation |
| `POST /api/regressions/gate` | `baseline_id`, `case_runs`, optional `candidate_ref` | 200 with the decision. **A refusal is also 200**: read `status` and `reason_codes` |

| Decision | Exit code of `reeprov gate` |
| --- | --- |
| `PASS`, `WARN` | 0 |
| `FAIL` | 1 |
| `INCONCLUSIVE`, `NOT_COMPARABLE` | 2 |
| No answer from the server | 3 |

## Submit a replay: runner key

| Request | Does |
| --- | --- |
| `POST /api/runs/{runId}/result-challenges` | Gives a challenge for one signature |
| `POST /api/runs/{runId}/replays` | Stores a signed replay |
| `POST /api/runs/{runId}/forks` | Stores a signed fork |

Use `reeprov host-replay` and `host-fork`, which do all three steps: [replay contracts](replay/host-contract.md).

## Without a key

`GET /api/health`, `GET /api/auth/session`, `POST /api/auth/unlock`, `POST /api/auth/lock`, and `GET /api/runs/examples/{runId}` (built-in example data).

## Errors

`{ "error": "<code>", "message": "…", "recoverable": true }`. Decide by the status and the code. The text can change.

| Status | Meaning | Send it again? |
| --- | --- | --- |
| 400 | Damaged JSON or a wrong field | No |
| 401 | Key missing, wrong, expired or revoked | No |
| 403 | The key may not do this, or it belongs to another project | No |
| 404 | It does not exist in your project | No |
| 409 | Conflict with something stored, or damaged evidence (`evidence_corrupted`) | No |
| 413 | Larger than `REEPROV_MAX_REQUEST_MB`, 32 MB unless changed | No, send less |
| 422 | Understood and refused: contradicts what is stored, or a wrong signature | No |
| 503 | The evidence could not be stored | Yes, with the same ids |

## For the owner

Creating projects, keys, suites, datasets, baselines and policies, comparing, investigating, exporting, importing and deleting need the owner's key. Use the [`reeprov` command](developer-guide.md) where it has one. The routes behind the archive are stable; the others are experimental.
