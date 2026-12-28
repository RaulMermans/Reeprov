# An agent that is released only through its gate

A small refund agent with its own `package.json`. It uses the published SDK and HTTP, and nothing else from Reeprov. The agent is scripted, so it needs no model.

| File | What it is |
| --- | --- |
| `agent.mjs` | The agent |
| `config/` | Four versions: `approved`, `regressed` (lost its refund limit), `fixed`, and `outage`, where every run fails |
| `suite.json`, `dataset.json` | The checks and the cases |
| `setup.mjs` | For the owner of the server, once |
| `run-cases.mjs` | For the pipeline: runs every case and records it |
| `campaign.mjs` | Measures several versions, several times each |
| `status.mjs` | What another application can show, with a key that only reads |
| `archive.mjs` | Moves the project to another server |
| `check.mjs` | Shows on an empty server that the gate refuses, accepts and leaves open what it should |
| `workflow-example.yml` | The pipeline of a real agent, for GitHub Actions |
| `.github/workflows/check.yml` | Runs `check.mjs` with the published packages, when this folder is a repository. **It needs `reeprov` 0.2.0-beta.1 on npm, which is not published yet** |

## Try it

In one step, on a server for tests that has no suite `refund-checks` yet: `REEPROV_ACCESS_KEY=… REEPROV_URL=… npm run check`. Or step by step:

With a Reeprov server, its `REEPROV_ACCESS_KEY`, and a copy of this folder:

```bash
npm install
export REEPROV_URL=http://127.0.0.1:3000 REEPROV_PROJECT_ID=refund-agent
REEPROV_ACCESS_KEY=… node setup.mjs
set -a; . ./keys.env; set +a
node run-cases.mjs --config config/approved.json --dataset refund-cases@1 --out approved.json
REEPROV_ACCESS_KEY=… node setup.mjs --baseline approved.json
```

The last command prints the id of the baseline. Now ask for the other two versions:

```bash
node run-cases.mjs --config config/regressed.json --dataset refund-cases@1 --out runs.json
npx reeprov gate --baseline <id> --cases runs.json
echo $?
```

`regressed` prints `FAIL` and exits with 1: it refunds an order above the limit. `fixed` prints `PASS` and exits with 0.

Then, as other people would use it:

```bash
node campaign.mjs --dataset refund-cases@1 --suite refund-checks@1 --repeat 2 approved regressed fixed
node status.mjs runs.json
REEPROV_ACCESS_KEY=… node archive.mjs export project.json
```

`npm run test:release-gate` in the Reeprov repository does all of this from a separate directory, and recovers the project on a second server. **This sample was written by the authors of Reeprov.** It shows that the public interface is enough. It is not an integration by somebody else.

## What it does not show

- The agent is scripted. The gate sees the same evidence as from a model, but one run for each case says little about an agent whose answers vary: use `--repeat`, and more cases.
- It records and evaluates. It does not replay: its runs have no checkpoints.
- `PASS` means that these cases did not get worse. It says nothing about others.
