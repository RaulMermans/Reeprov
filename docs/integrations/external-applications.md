# Show reliability information in your own application

For an application with its own backend and interface that wants to show what Reeprov knows about its agents. Reeprov needs no change and no Studio.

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

## Endpoints for a read-only key

| Request | Gives | Scope |
| --- | --- | --- |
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

## Not there yet

Requirements for later work, not implemented: short-lived tokens for browsers, components to embed, an MCP server, notifications when a run changes, and keys that cover several projects.
