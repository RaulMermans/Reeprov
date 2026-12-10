#!/usr/bin/env python3
"""Minimal custom Python agent with Reeprov capture. No paid model credentials."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "packages" / "client-python" / "src"))

from reeprov_client import ReeprovClient  # noqa: E402


def mock_model(ticket: str) -> dict[str, str]:
    if "outage" in ticket.lower():
        return {"decision": "escalate", "reason": "service outage keyword"}
    return {"decision": "resolve", "reason": "standard request"}


def lookup_account(account: str) -> dict[str, bool]:
    return {"active": account != "missing"}


def run(fail: bool) -> str:
    client = ReeprovClient(
        url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
        ingest_key=os.environ.get("REEPROV_INGEST_KEY"),
        project_id=os.environ.get("REEPROV_PROJECT_ID", "connect-python-agent"),
        workflow_id="main",
        fail_open=False,
    )
    issues = client.validate_configuration()
    if issues:
        print("\n".join(issues), file=sys.stderr)

    ticket = "P0 outage on payments" if fail else "Reset password for acct-1"
    run_id = client.start_run(summary=ticket, agent_id="connect-python-agent")
    try:
        account = lookup_account("acct-1" if not fail else "missing")
        client.tool_call_completed(
            run_id=run_id,
            tool_name="lookup_account",
            arguments={"account": "acct-1" if not fail else "missing"},
            output=account,
            permission_class="read_only",
        )
        decision = mock_model(ticket)
        client.model_call_completed(
            run_id=run_id,
            model="mock-classifier",
            provider="local-mock",
            prompt=ticket,
            response=decision,
        )
        if fail or not account["active"]:
            raise RuntimeError("account lookup failed")
        client.complete_run(run_id=run_id, summary="Resolved locally", output=decision)
    except Exception as exc:
        client.fail_run(run_id=run_id, error_summary=str(exc))
        raise
    return run_id


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fail", action="store_true")
    args = parser.parse_args()
    run_id = run(fail=args.fail)
    print(run_id)


if __name__ == "__main__":
    main()
