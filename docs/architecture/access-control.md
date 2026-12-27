# Access control

Every route declares one capability in [`routeInventory.ts`](../../lib/auth/routeInventory.ts), and `authorizeRequest` in [`accessControl.ts`](../../lib/auth/accessControl.ts) checks it. A test tries every key at every route.

## Keys

| Key | Looks like | Reaches | Who holds it |
| --- | --- | --- | --- |
| Owner | `REEPROV_ACCESS_KEY`, or a browser session | Everything | The operator only |
| Ingest | `ree_live_…` | Writes to its own project | The agent |
| Read-only | `ree_read_…` | Reads its own project | The backend of an application that shows results |
| Runner | `ree_run_…` | Reads its own project and submits results | The machine that replays |
| Gate | `ree_gate_…` | Reads its own project, evaluates its runs and asks for release decisions | The CI pipeline |
| Signing key | A PEM file | Nothing. It signs, it does not log in | The same machine. **It never leaves it** |

Project keys are stored as hashes and shown once. They can expire (`--expires-days`) and are refused with the next request after revocation, on every server.

## Permissions

| Operation | Owner | Ingest | Read-only | Runner | Gate | Unauthorized |
| --- | --- | --- | --- | --- | --- | --- |
| Send runs, events, calls, checkpoints, OTLP, imports | Yes | Own project | No | No | No | No |
| API versions and the routes for project keys (`GET /api/contracts`) | Yes | No | Yes | Yes | Yes | No |
| List runs; status, evaluations, gates, replay eligibility, attribution | Yes | No | Own project | Own project | Own project | No |
| Recorded inputs, outputs, state and replays | Yes | No | Only with `--content` | Own project | Only with `--content` | No |
| Get a challenge, submit a replay or fork | Yes | No | No | Own project, signed | No | No |
| Read a suite or dataset with its cases, evaluate runs, ask for a decision | Yes | No | No | No | Own project | No |
| Create or change suites, datasets, policies and baselines | Yes | No | No | No | No | No |
| Compare, investigate, change settings | Yes | No | No | No | No | No |
| Issue and revoke credentials, register runner keys | Yes | No | No | No | No | No |
| Export and import a project | Yes | No | No | No | No | No |
| Delete a run or a project | Yes, with confirmation for a project | No | No | No | No | No |
| Health and session status | Yes | Yes | Yes | Yes | Yes | Yes |

A project key that asks for another project's run gets 404, as if the run did not exist. `tests/s29/scopedAccess.test.ts` and `tests/s32/gateCredential.test.ts` check all of this on files and PostgreSQL, and that a refused request changes nothing.

In `personal_local`, requests from the same machine need no key. A request that brings a project key is still held to that key.

Comparisons use `crypto.timingSafeEqual`. Locking a browser session is stored, so it holds on other servers and after a restart.

## Issue and revoke

With `REEPROV_ACCESS_KEY` and `REEPROV_URL` set, on the operator's machine:

```bash
reeprov credentials issue --project my-agent --role read --label "status page" --expires-days 90
reeprov credentials issue --project my-agent --role runner --label "laptop"
reeprov credentials issue --project my-agent --role gate --label "ci"
reeprov credentials revoke --project my-agent --id cred_…
```

Runner signing keys are described in the [replay contracts](../replay/host-contract.md#sign-results).
