"""LangGraph callback adapter. Fail-open: telemetry errors never abort the graph."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any

try:
    from langchain_core.callbacks import BaseCallbackHandler
except ImportError:  # pragma: no cover
    class BaseCallbackHandler:  # type: ignore[no-redef]
        pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class ReeprovLangGraphHandler(BaseCallbackHandler):
    """Records node/tool events from LangChain callback events fired by LangGraph."""

    def __init__(self, client: Any, *, graph_name: str = "langgraph") -> None:
        self.client = client
        self.graph_name = graph_name
        self.run_id: str | None = None
        self.nodes: list[dict[str, Any]] = []
        self._open: dict[str, dict[str, Any]] = {}

    def start(self, summary: str) -> str:
        self.run_id = self.client.start_run(summary=summary, workflow_id=self.graph_name)
        return self.run_id

    def on_chain_start(self, serialized: dict[str, Any] | None, inputs: dict[str, Any], *, run_id: Any, parent_run_id: Any = None, **_: Any) -> None:
        name = (serialized or {}).get("name") or (serialized or {}).get("id") or "node"
        node_id = str(run_id)
        record = {
            "id": node_id,
            "name": str(name),
            "kind": "node",
            "parent_id": str(parent_run_id) if parent_run_id else None,
            "started_at": _now(),
            "input_summary": str(inputs)[:500],
        }
        self._open[node_id] = record
        self.nodes.append(record)

    def on_chain_end(self, outputs: Any, *, run_id: Any, **_: Any) -> None:
        node = self._open.get(str(run_id))
        if not node:
            return
        node["ended_at"] = _now()
        node["status"] = "completed"
        node["output_summary"] = str(outputs)[:500]
        self._emit(node)

    def on_chain_error(self, error: BaseException, *, run_id: Any, **_: Any) -> None:
        node = self._open.get(str(run_id))
        if not node:
            return
        node["ended_at"] = _now()
        node["status"] = "failed"
        node["output_summary"] = str(error)[:500]
        self._emit(node)

    def on_tool_start(self, serialized: dict[str, Any] | None, input_str: str, *, run_id: Any, parent_run_id: Any = None, **_: Any) -> None:
        node_id = str(run_id)
        record = {
            "id": node_id,
            "name": (serialized or {}).get("name") or "tool",
            "kind": "tool",
            "parent_id": str(parent_run_id) if parent_run_id else None,
            "started_at": _now(),
            "input_summary": str(input_str)[:500],
        }
        self._open[node_id] = record
        self.nodes.append(record)

    def on_tool_end(self, output: Any, *, run_id: Any, **_: Any) -> None:
        node = self._open.get(str(run_id))
        if not node:
            return
        node["ended_at"] = _now()
        node["status"] = "completed"
        node["output_summary"] = str(output)[:500]
        self._emit(node)

    def complete(self, summary: str) -> None:
        if self.run_id:
            self.client.complete_run(run_id=self.run_id, summary=summary)

    def fail(self, summary: str) -> None:
        if self.run_id:
            self.client.fail_run(run_id=self.run_id, error_summary=summary)

    def export_payload(self) -> dict[str, Any]:
        return {
            "adapter": "langgraph",
            "graph_name": self.graph_name,
            "run_id": self.run_id,
            "nodes": self.nodes,
        }

    def _emit(self, node: dict[str, Any]) -> None:
        if not self.run_id:
            return
        try:
            event_type = "tool_call_completed" if node.get("kind") == "tool" else "node_completed"
            if node.get("status") == "failed":
                event_type = "tool_call_failed" if node.get("kind") == "tool" else "node_failed"
            self.client.emit_trace_event({
                "event_id": f"{self.run_id}:{node['id']}:end",
                "run_id": self.run_id,
                "workflow_id": self.graph_name,
                "node_id": node["id"],
                "timestamp": node.get("ended_at") or _now(),
                "event_type": event_type,
                "status": node.get("status") or "completed",
                "metadata": {"source_adapter": "langgraph", "checkpoint_restorable": False},
            })
        except Exception:
            return


def client_from_env():
    from reeprov_client import ReeprovClient

    return ReeprovClient(
        url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
        ingest_key=os.environ["REEPROV_INGEST_KEY"],
        project_id=os.environ.get("REEPROV_PROJECT_ID", "langgraph-agent"),
        project_name="LangGraph example",
        workflow_id="triage",
    )
