# Connect example — custom Python agent

Minimal existing-agent style program: input → mock model → tool lookup → success or controlled failure.

## Install

PyPI has only the older 0.1.0b1. From the repository root:

```bash
pip install ./packages/client-python
```

Or run with `PYTHONPATH=packages/client-python/src`.

## Configure

```bash
export REEPROV_URL=http://127.0.0.1:3000
export REEPROV_PROJECT_ID=connect-python-agent
export REEPROV_INGEST_KEY=ree_live_...   # from Connect Agent wizard
```

Create the project in Studio first. Public demo does not issue keys.

## Run

```bash
python examples/connect/python-agent/agent.py
python examples/connect/python-agent/agent.py --fail
```

Open the printed `run_id` under Executions. Host replay of Python is unsupported.
