#!/usr/bin/env python3
"""A real LangGraph graph: scripted model, tools, a branch, a checkpoint and a failure. No paid model.

    pip install -r requirements.txt
    python run.py            # classify -> lookup
    python run.py --fail     # classify -> escalate, whose tool raises
"""

from __future__ import annotations

import argparse
import json
from typing import TypedDict

from langchain_core.language_models import FakeListChatModel
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from reeprov_langgraph import ReeprovLangGraphHandler, client_from_env


class State(TypedDict, total=False):
    ticket: str
    route: str
    result: str


@tool
def lookup_account(account: str) -> str:
    """Return the status of an account."""
    return "active"


@tool
def page_on_call(ticket: str) -> str:
    """Page the on-call engineer."""
    raise RuntimeError("controlled failure: pager unavailable")


def build_graph(route: str):
    model = FakeListChatModel(responses=[route])

    def classify(state: State) -> State:
        return {"route": str(model.invoke(f"Route this ticket: {state['ticket']}").content)}

    def lookup(state: State) -> State:
        return {"result": lookup_account.invoke({"account": "acct-1"})}

    def escalate(state: State) -> State:
        return {"result": page_on_call.invoke({"ticket": state["ticket"]})}

    graph = StateGraph(State)
    graph.add_node("classify", classify)
    graph.add_node("lookup", lookup)
    graph.add_node("escalate", escalate)
    graph.add_edge(START, "classify")
    graph.add_conditional_edges("classify", lambda state: state["route"], {"lookup": "lookup", "escalate": "escalate"})
    graph.add_edge("lookup", END)
    graph.add_edge("escalate", END)
    return graph.compile(checkpointer=InMemorySaver())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fail", action="store_true")
    parser.add_argument("--export", help="also write the run as JSON for offline import")
    args = parser.parse_args()

    app = build_graph("escalate" if args.fail else "lookup")
    handler = ReeprovLangGraphHandler(client_from_env(), graph_name="triage")
    run_id = handler.start("LangGraph triage")
    config = {"callbacks": [handler], "configurable": {"thread_id": run_id}}
    error = None
    try:
        app.invoke({"ticket": "outage on payments" if args.fail else "reset password"}, config=config)
    except RuntimeError as exc:
        error = str(exc)
    state = app.get_state(config)
    handler.checkpoint_reached(state.config["configurable"]["checkpoint_id"], state.values)
    if error:
        handler.fail(error)
    else:
        handler.complete("Resolved")
    if args.export:
        with open(args.export, "w", encoding="utf-8") as out:
            json.dump(handler.export_payload(), out)
    print(json.dumps({"run_id": run_id, "error": error}))
    return 0 if bool(error) == args.fail else 1


if __name__ == "__main__":
    raise SystemExit(main())
