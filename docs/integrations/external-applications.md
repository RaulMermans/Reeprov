# Show reliability information in your own application

For any application, whatever it is built with, that has its own backend and interface that wants to show what Reeprov knows about its agents. Reeprov needs no change and no Studio.

## Setup

1. The operator issues a read-only key: `reeprov credentials issue --project my-agent --role read --label "my app"`.
2. Your **backend** keeps it as a secret. Never send it to a browser or an app: whoever has it reads the whole project.
3. Your backend checks its own user, asks Reeprov, and passes on what that user may see.

```js
// In your backend, after your own access check.
const res = await fetch(`${process.env.REEPROV_URL}/api/runs/${encodeURIComponent(runId)}/reliability`, {
  headers: { "x-reeprov-key": process.env.REEPROV_READ_KEY },
});
if (!res.ok) throw new Error(`Reeprov answered ${res.status}`);
const { evidence, evaluations, replays, gates } = await res.json();
```

## Before you rely on it

`GET /api/contracts` takes any project key and answers with `api.version`, `api.server_version`, the replay and archive versions, and `endpoints`: every route that a project key opens, and which kind of key. It is made from the server's own access rules. Stop, or show "unknown", if `api.version` is not the one you know. [What is stable](../architecture/api-stability.md)

## Connect your records to Reeprov's

Store Reeprov's ids with your own record of the execution.

| Id | From | Finds |
| --- | --- | --- |
| `run_id` | `startRun`. Or send your own: any id that is unique on the server | `/api/runs/{id}/reliability` |
| `workflow_id` | You choose it | Which agent or process it was |
| `candidate_ref` | You send it to the gate, for example a commit | The decision about that version |
| `gate_id`, `baseline_id`, `evaluation_run_id` | The gate's answer | The decision, and what it was made from |

Deleting a run in Reeprov does not tell your application. Expect 404 for an id that you stored.

[`status.mjs`](../../examples/release-gate/status.mjs) is a complete example, and CI runs it with a key that only reads.

## Endpoints for a read-only key

| Request | Gives | Scope |
| --- | --- | --- |
| `GET /api/contracts` | Versions, and the routes for project keys | `runs:read` |
| `GET /api/runs` | The runs of the key's project, without free text | `runs:read` |
| `GET /api/runs/{id}/reliability` | State of the evidence, evaluations, replays, forks, gates, and who produced what | `runs:read` |
| `GET /api/baselines?project_id=…` | The approved baselines, with suite and dataset version | `runs:read` |
| `GET /api/regressions/gate?baseline_id=…` | The decisions against a baseline, newest first | `runs:read` |
| `GET /api/regressions/gate?id=…` | One decision, whether it still holds, and whether it authorizes a release | `runs:read` |
| `GET /api/runs/{id}/replay-eligibility` | Whether and from where it can be replayed | `runs:read` |
| `GET /api/runs/{id}/canonical`, `/checkpoints`, `/replays`, `GET /api/runs/{id}` | Recorded content | `content:read`, issued with `--content` |

| Answer | Meaning |
| --- | --- |
| 401 | Key missing, revoked or expired |
| 403 | The key may not do this |
| 404 | No such run in your project |
| 409 `evidence_corrupted` | The stored evidence is damaged. Show that, not an older result |

## Show it correctly

- `evidence.state` `UNFINISHED` means that no end was reported. The agent may have died.
- `evidence.state` `DAMAGED` means that nothing about this run may be relied on.
- Say "signed by", not "verified by". `outcome_check` says whether an outcome was checked. See the [trust model](../security/evidence-trust-model.md).
- `EXTERNAL_ASSERTION` is somebody else's verdict.

- Show `authorizes_release`, not the stored status alone: a decision can be outdated.
- `INCONCLUSIVE` and `NOT_COMPARABLE` are neither good nor bad. Say "not decided".

A read-only key gets the codes of a decision, not text that comes from runs.

## Start a replay

The server never runs agent code, so no endpoint starts a replay. Run `reeprov host-replay` where your agent lives, with a **separate** runner credential and signing key ([how](../replay/host-contract.md#sign-results)). Your backend then reads the result with its read-only key.

## Possible later

None of this exists, and none of it is promised. It is written down so that it can be added without changing what you use today. All of it would be general: Reeprov takes no code for one application.

| Extension | What it would need | What stays |
| --- | --- | --- |
| Notifications when a run, evaluation or decision changes | Signed deliveries, repeated until they are confirmed, with ids and no content | The routes above remain the source. Until then, ask again: decisions are cheap to read |
| Tokens for browsers | Short life, one project, read only, given out by your backend | Read-only keys |
| Components to embed | Built on the public routes alone | The routes |
| An MCP server | The same routes and permissions, as tools that only read | Permissions |
| Keys for several projects | A list of projects in the credential | One project per key |
| A stream of new runs | An order that does not change, and a position to go on from | `GET /api/runs` |
