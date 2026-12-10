#!/usr/bin/env python3
"""Real LangGraph StateGraph with a mock decision node, tool, branch, and controlled failure."""

from __future__ import annotations

import argparse
import json
import sys
from typing import TypedDict

from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "packages" / "client-python" / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from reeprov_langgraph import ReeprovLangGraphHandler, client_from_env  # noqa: E402


class State(TypedDict):
    ticket: str
    route: str
    result: str


def classify(state: State) -> State:
    route = "lookup" if "reset" in state["ticket"] else "fail"
    return {**state, "route": route}


def lookup_account(state: State) -> State:
    return {**state, "result": "account-active"}


def fail_node(state: State) -> State:
    raise RuntimeError("controlled failure")


def build_graph():
    from langgraph.graph import END, START, StateGraph

    graph = StateGraph(State)
    graph.add_node("classify", classify)
    graph.add_node("lookup", lookup_account)
    graph.add_node("fail", fail_node)
    graph.add_edge(START, "classify")
    graph.add_conditional_edges(
        "classify",
        lambda state: state["route"],
        {"lookup": "lookup", "fail": "fail"},
    )
    graph.add_edge("lookup", END)
    graph.add_edge("fail", END)
    return graph.compile()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--ticket", default="reset password for acct-1")
    parser.add_argument("--fail", action="store_true")
    args = parser.parse_args()
    try:
        app = build_graph()
    except ImportError:
        print("langgraph is not installed. pip install langgraph", file=sys.stderr)
        return 2

    handler = ReeprovLangGraphHandler(client_from_env(), graph_name="triage")
    handler.start("LangGraph triage")
    ticket = "unknown" if args.fail else args.ticket
    try:
        result = app.invoke({"ticket": ticket, "route": "", "result": ""}, config={"callbacks": [handler]})
        handler.complete(str(result))
        print(json.dumps({"ok": True, "run_id": handler.run_id, "result": result, "export": handler.export_payload()}))
        return 0
    except Exception as exc:
        handler.fail(str(exc))
        print(json.dumps({"ok": False, "run_id": handler.run_id, "error": str(exc), "export": handler.export_payload()}))
        return 0 if args.fail else 1


if __name__ == "__main__":
    raise SystemExit(main())
