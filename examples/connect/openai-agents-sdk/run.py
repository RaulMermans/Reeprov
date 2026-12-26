#!/usr/bin/env python3
"""A real OpenAI Agents SDK Runner with a scripted model: tools, a handoff and a failure. No API key.

    pip install -r requirements.txt
    python run.py            # a tool call, a tool that fails, a handoff
    python run.py --fail     # the run stops at max_turns
"""

from __future__ import annotations

import argparse
import json

from agents import Agent, Runner, function_tool, set_trace_processors
from agents.exceptions import MaxTurnsExceeded
from agents.testing import ScriptedModel, assistant_message, function_call
from reeprov_openai_agents import ReeprovTracingProcessor, client_from_env


@function_tool
def lookup_account(account: str) -> str:
    """Return the status of an account."""
    if account == "missing":
        raise ValueError("no such account")
    return "active"


def build_agent(fail: bool) -> Agent:
    def lookup(account: str, call_id: str):
        return [function_call("lookup_account", {"account": account}, call_id=call_id)]

    if fail:
        return Agent(name="Triage", tools=[lookup_account], model=ScriptedModel([lookup("acct-1", str(i)) for i in range(5)]))
    billing = Agent(name="Billing", model=ScriptedModel([[assistant_message("refund issued")]]))
    return Agent(
        name="Triage",
        instructions="Look the account up, then hand off.",
        tools=[lookup_account],
        handoffs=[billing],
        model=ScriptedModel([lookup("missing", "1"), lookup("acct-1", "2"), [function_call("transfer_to_billing", {}, call_id="3")]]),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fail", action="store_true")
    parser.add_argument("--export", help="also write the run as JSON for offline import")
    args = parser.parse_args()

    processor = ReeprovTracingProcessor(client_from_env(), workflow_id="triage")
    set_trace_processors([processor])
    output, error = None, None
    try:
        output = Runner.run_sync(build_agent(args.fail), "refund for acct-1", max_turns=4 if not args.fail else 2).final_output
    except MaxTurnsExceeded as exc:
        error = str(exc)
    if args.export:
        with open(args.export, "w", encoding="utf-8") as out:
            json.dump(processor.export_payload(), out)
    print(json.dumps({"run_id": processor.run_id, "output": output, "error": error}))
    return 0 if bool(error) == args.fail else 1


if __name__ == "__main__":
    raise SystemExit(main())
