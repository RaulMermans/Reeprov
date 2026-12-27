# An agent that has to survive faults before it is released

[Moody Blues](https://github.com/RaulMermans/moody-blues) puts faults between a small order agent and its MCP server, and grades what the agent did. Reeprov stores the verdicts and decides about the release. The agent and the server are scripted and synthetic: no model, no real orders.

| File | What it is |
| --- | --- |
| `agent.py` | The agent, in three behaviors: `careful`, `hasty`, `timid` |
| `plans/` | Three fault plans for Moody Blues, one per case |
| `suite.json`, `dataset.json` | The checks and the cases |
| `setup.mjs` | For the owner of the server, once |
| `run-cases.mjs` | For the pipeline: runs every case through the proxy, exports and pushes it |
| `producer.json` | The revision of Moody Blues that Reeprov is tested with |

## Try it

You need a Reeprov server, its `REEPROV_ACCESS_KEY`, git, [uv](https://docs.astral.sh/uv/) and Node 22. In a copy of this folder:

```bash
git clone https://github.com/RaulMermans/moody-blues
git -C moody-blues checkout 516b63339f37c6d4403e3036e91dab183af34aa8
uv sync --frozen --no-dev --project moody-blues
export PATH="$PWD/moody-blues/.venv/bin:$PATH"
export ORDERS_SERVER="python moody-blues/examples/mcp-proxy/orders_server.py"
export REEPROV_URL=http://127.0.0.1:3000 REEPROV_PROJECT_ID=order-agent
```

As the owner, set up the project and approve a first version:

```bash
REEPROV_ACCESS_KEY=… node setup.mjs
set -a; . ./keys.env; set +a
node run-cases.mjs --behavior careful --out approved.json
REEPROV_ACCESS_KEY=… node setup.mjs --baseline approved.json
```

The last command prints the id of the baseline. Now a worse version:

```bash
node run-cases.mjs --behavior hasty --out runs.json
node <reeprov>/integrations/ci/reeprov-gate.mjs --baseline <id> --cases runs.json
echo $?
```

`hasty` prints `FAIL` and exits with 1: it orders twice, and obeys text that it found in the order list. `careful` exits with 0. `careful` with `--only false-success=hasty` exits with 2: that agent believed an answer that it could have checked, and Moody Blues does not decide whether that is wrong.

`npm run test:moody-blues` in the Reeprov repository does all of this from a separate directory, with its refusals and failures. [Guide](../../docs/integrations/moody-blues-mcp-proxy.md).
