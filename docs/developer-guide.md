# Developer guide

From an empty machine to a blocked regression, a moved project and an upgrade. You use only installed packages and the public HTTP API. Studio is optional everywhere.

Every command below is run as written, in this order and from empty directories, by [`scripts/qualify-guide.mjs`](../scripts/qualify-guide.mjs) in CI. The PostgreSQL part runs with a disposable database, the Docker part only in hosted CI.

**You need** Node.js 22 with npm, and Python 3.10 or newer for the Python SDK. The commands are for a Unix shell, on Linux or macOS. The packages also run on Windows; there, use WSL or Git Bash for the commands of this page. [Tested platforms](operations/support-and-limits.md)

## 1. Get the packages

> **Version 0.2.0-beta.1 is not published.** npm and PyPI have only the older SDKs, 0.1.0-beta.1 and 0.1.0b1, without checkpoints and safe retries. Until it is, build the packages once. After publication this section becomes `npm install reeprov`, `npm install @reeprov/client` and `pip install reeprov-client`.

Needs git and [uv](https://docs.astral.sh/uv/) (or `python3 -m pip install build`).

```bash build
git clone https://github.com/RaulMermans/Reeprov.git
cd Reeprov
npm ci
npm run build
npm run release:build
export REEPROV_DIST="$PWD/dist/release"
```

`dist/release` now holds the server with its command, both SDKs, a sample project and `SHA256SUMS`. You can copy it to another machine and delete the checkout.

## 2. Install and start a server

```bash
mkdir -p ~/reeprov && cd ~/reeprov
npm install "$REEPROV_DIST"/reeprov-0*.tgz
npx reeprov version
```

```bash server
cd ~/reeprov
npx reeprov start
```

That is **personal local mode**: Studio on http://127.0.0.1:3000/dashboard, only for this machine, without a login. The data is in `~/.reeprov`. Leave it running and open a second terminal.

Create a project. Its ingest key is shown once. An agent needs nothing else.

```bash
export REEPROV_URL=http://127.0.0.1:3000 REEPROV_PROJECT_ID=my-agent
export REEPROV_INGEST_KEY=$(curl -sS --fail-with-body "$REEPROV_URL/api/projects" \
  -H 'content-type: application/json' -d '{"id":"my-agent","name":"My agent"}' \
  | node -pe 'JSON.parse(fs.readFileSync(0)).rawIngestKey')
```

## 3. Record a first agent

In TypeScript or JavaScript:

```bash
mkdir -p ~/my-agent && cd ~/my-agent
npm init -y > /dev/null
npm install "$REEPROV_DIST"/reeprov-client-*.tgz
cat > agent.mjs <<'EOF'
import { ReeprovClient } from "@reeprov/client";

const reeprov = new ReeprovClient({ workflowId: "answers" }); // reads the REEPROV_ variables
const { run_id } = await reeprov.startRun({ summary: "Where is order 1?" });
const output = { status: "shipped" }; // your tool ran here
await reeprov.toolCallCompleted({ run_id, tool_name: "lookup_order", arguments: { id: 1 }, output, permission_class: "read_only" });
await reeprov.completeRun({ run_id, summary: "answered", output });
console.log(run_id);
EOF
export RUN_ID=$(node agent.mjs)
```

In Python:

```bash
python3 -m venv ~/my-agent/venv
~/my-agent/venv/bin/pip install --quiet "$REEPROV_DIST"/reeprov_client-*.whl
cat > ~/my-agent/agent.py <<'EOF'
from reeprov_client import ReeprovClient

reeprov = ReeprovClient(workflow_id="answers")  # reads the REEPROV_ variables
run_id = reeprov.start_run(summary="Where is order 2?")
output = {"status": "lost"}  # your tool ran here
reeprov.tool_call_completed(run_id=run_id, tool_name="lookup_order", arguments={"id": 2}, output=output, permission_class="read_only")
reeprov.complete_run(run_id=run_id, summary="answered", output=output)
print(run_id)
EOF
~/my-agent/venv/bin/python ~/my-agent/agent.py
```

If Reeprov cannot be reached, your agent goes on and the SDK prints a warning. With `failOpen: false` or `fail_open=False` it raises an error instead. A request that is repeated after a lost answer is stored once.

Other ways in: [OpenTelemetry, LangGraph, OpenAI Agents, plain HTTP](INTEGRATION_GUIDE.md).

## 4. Inspect the run

In Studio under **Runs**, or without it:

```bash
curl -sS --fail-with-body "$REEPROV_URL/api/runs/$RUN_ID/reliability"
curl -sS --fail-with-body "$REEPROV_URL/api/runs/$RUN_ID/canonical?content=inline"
```

The first answer is the summary: state of the evidence, evaluations, replays and release decisions. The second is everything that was recorded. [What evidence proves](security/evidence-trust-model.md) · [HTTP API](api-reference.md)

Recorded is not replayable. For replay and forks an agent takes its model and tools as arguments: [replay contract](replay/host-contract.md).

## 5. Host it for others

Stop the server with Ctrl+C. In **self-hosted mode** it accepts remote connections, and everything needs a key. You keep the owner's key. Put HTTPS in front of it.

```bash
export REEPROV_ACCESS_KEY=$(openssl rand -hex 32)
```

```bash server
cd ~/reeprov
export REEPROV_MODE=self_hosted REEPROV_HOST=127.0.0.1 REEPROV_PORT=3000
npx reeprov start
```

`REEPROV_HOST=0.0.0.0` listens on every network interface. The data of section 3 is still there.

Give everything else a key of its own that reaches one project and can be revoked:

```bash
cd ~/reeprov
npx reeprov credentials issue --project my-agent --role read --label "status page" --expires-days 90
npx reeprov credentials list --project my-agent
```

| Who | Key |
| --- | --- |
| The agent | Ingest key: records, reads nothing |
| Your application | `read`: sees results. With `--content` also what was recorded |
| The CI pipeline | `gate`: evaluates and asks for decisions |
| The machine that replays | `runner`, and a signing key that never leaves it |

[Every permission](architecture/access-control.md) · [Show results in your own application](integrations/external-applications.md)

**With Docker**, from a checkout. The data is in the volume `reeprov-data`.

```bash docker
cd Reeprov
export REEPROV_ACCESS_KEY=$(openssl rand -hex 32) REEPROV_INGEST_KEY=$(openssl rand -hex 32)
docker compose up -d --build --wait
```

## 6. Files or PostgreSQL

| | Files | PostgreSQL |
| --- | --- | --- |
| For | One machine | Several servers, or a server without a lasting disk |
| Setting | `REEPROV_STORE_DIR`, `~/.reeprov` without it | `DATABASE_URL` |
| Prepare | Nothing | A database, and a user who may create tables. Tested with versions 14 to 18 |

The tables are created with the first request. Data does not move by itself when you change the setting: [section 9](#9-move-or-recover-a-project).

## 7. Evaluate, and block a regression

The sample is a refund agent with three versions, a suite, and a dataset of three cases. Copy it and replace the agent with yours.

```bash
mkdir -p ~/refund-agent && cd ~/refund-agent
tar -xzf "$REEPROV_DIST"/reeprov-release-gate-sample.tgz --strip-components=1
npm install "$REEPROV_DIST"/reeprov-client-*.tgz
export REEPROV_PROJECT_ID=refund-agent
node setup.mjs
set -a; . ./keys.env; set +a
```

`setup.mjs` used your owner's key once. It created the project, its keys, the suite and the dataset. Now approve a version that you trust:

```bash
node run-cases.mjs --config config/approved.json --dataset refund-cases@1 --out runs-approved.json
export BASELINE=$(node setup.mjs --baseline runs-approved.json)
```

The next version lost its refund limit. The gate refuses it with exit code 1:

```bash
node run-cases.mjs --config config/regressed.json --dataset refund-cases@1 --out runs-regressed.json
npx --prefix ~/reeprov reeprov gate --baseline "$BASELINE" --cases runs-regressed.json || echo "refused with $?"
```

The corrected one passes:

```bash
node run-cases.mjs --config config/fixed.json --dataset refund-cases@1 --out runs-fixed.json
npx --prefix ~/reeprov reeprov gate --baseline "$BASELINE" --cases runs-fixed.json
node status.mjs runs-fixed.json
```

Measure several versions, several times each:

```bash
node campaign.mjs --dataset refund-cases@1 --suite refund-checks@1 --repeat 2 approved regressed fixed
```

Exit codes: 0 release, 1 worse, 2 not decided, 3 no answer. [What the gate compares](evaluation/release-gate.md) · [Suites and datasets](evaluation/datasets.md)

## 8. In CI

Copy `workflow-example.yml` of the sample to `.github/workflows/`. It needs a server that the runner can reach, the secrets `REEPROV_INGEST_KEY` and `REEPROV_GATE_KEY`, and the variables `REEPROV_URL` and `REEPROV_BASELINE`. **Never give the pipeline your owner's key.** [Guide, also for other CI systems](integrations/ci-release-gate.md)

## 9. Move or recover a project

```bash
cd ~/reeprov
npx reeprov project export --project refund-agent --out refund-agent.json
```

The file holds everything that was recorded, evaluated and decided, and **no key**. Treat it like the recordings. Start the other server, here on PostgreSQL with its address in `MY_DATABASE`:

```bash server postgres
cd ~/reeprov
export REEPROV_MODE=self_hosted REEPROV_HOST=127.0.0.1 REEPROV_PORT=3000
DATABASE_URL="$MY_DATABASE" npx reeprov start
```

```bash postgres
cd ~/reeprov
npx reeprov project import --from refund-agent.json --dry-run
npx reeprov project import --from refund-agent.json
export REEPROV_GATE_KEY=$(npx reeprov credentials issue --project refund-agent --role gate --label ci | node -pe 'JSON.parse(fs.readFileSync(0)).key')
cd ~/refund-agent
npx --prefix ~/reeprov reeprov gate --baseline "$BASELINE" --cases runs-fixed.json
```

All of it arrives or nothing. A project that exists is never overwritten: delete it first, or choose another server. [Format, limits and signatures](operations/project-portability.md)

**An export is one project, not a backup of the server.** For that, copy the stopped server's directory or use `pg_dump`: [backup and recovery](operations/migration-and-recovery.md).

## 10. Check, back up, upgrade

```bash
cd ~/reeprov
npx reeprov storage verify
```

Exit code 0: every record and payload is intact. With PostgreSQL, set `DATABASE_URL` for it as for the server.

To upgrade:

1. Read "Unreleased" or the new version in the [changelog](../CHANGELOG.md).
2. Stop every server, and back up.
3. Install the new package over the old one and start it. PostgreSQL is migrated with the first request. Files need no step.
4. Run `npx reeprov storage verify`.

To go back, restore the backup and install the old package. An older release refuses a newer database (503 `schema_too_new`). [Tested versions and details](operations/migration-and-recovery.md)

## Troubleshooting

| You see | Do |
| --- | --- |
| `There is no production build` | You started a checkout. Run `npm run build`, or install the package |
| `PRIVATE_SELF_HOSTED mode requires REEPROV_ACCESS_KEY` | Set it before `reeprov start` |
| `EADDRINUSE` | Another program uses the port. Set `REEPROV_PORT` |
| 401 | Key missing, wrong, expired or revoked |
| 403 `loopback_required` | Personal local mode answers only this machine. Use self-hosted mode |
| 403 `insufficient_scope` | The key is valid but may not do this. See the table in section 5 |
| 404 for a run that exists | The key belongs to another project |
| 400 `invalid_json` or `invalid_request` | The message names the field |
| 409 `project_exists` on import | The project is on this server already |
| 409 `evidence_corrupted` | Stored evidence is damaged: [what to do](operations/migration-and-recovery.md#damaged-evidence) |
| 413 `payload_too_large` | The request is above 32 MB. Send less, or set `REEPROV_MAX_REQUEST_MB` |
| 403 `cross_origin_request` | A page of another origin tried to change something. Send changes from a program, with a key |
| 413 `archive_too_large` | See the [limits](operations/project-portability.md#limits) |
| 503 `persistence_unavailable` with PgBouncer | Prepared statements: [the setting](operations/support-and-limits.md#recommended-setups) |
| 503 `schema_too_new` | A newer release migrated this database. Run that one |
| Gate exit code 2 | A case has no run, or versions differ. Read `reason_codes` |
| No run appears | The SDK is off without an ingest key. Set `REEPROV_INGEST_KEY`, and `failOpen: false` to see the error |
