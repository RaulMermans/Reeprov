"""LangGraph callback adapter for Reeprov. Copy this file next to your graph.

Records what LangGraph reports: nodes with their hierarchy, model calls, tool
calls, errors and completion. It is observation: nothing here can be replayed,
and a LangGraph checkpoint is recorded as "reached", never as restorable.

Telemetry never stops the graph. With the client's fail_open=False, a record
that Reeprov did not accept is reported by LangChain as a callback error.
"""

from __future__ import annotations

import os
import threading
from datetime import datetime, timezone
from typing import Any

from langchain_core.callbacks import BaseCallbackHandler

HIDDEN = "langsmith:hidden"  # LangGraph marks its own plumbing with this tag.


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _without_none(values: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in values.items() if value is not None}


class ReeprovLangGraphHandler(BaseCallbackHandler):
    """One handler records one graph run: start(), invoke the graph, complete() or fail()."""

    # Keep start before end when an async graph runs callbacks in threads.
    run_inline = True

    def __init__(self, client: Any, *, graph_name: str = "langgraph") -> None:
        self.client = client
        self.graph_name = graph_name
        self.run_id: str | None = None
        self.thread_id: str | None = None
        self.error: str | None = None
        self.nodes: list[dict[str, Any]] = []
        self._open: dict[str, dict[str, Any]] = {}
        self._hidden: dict[str, str | None] = {}
        self._lock = threading.Lock()

    # ── Run ──────────────────────────────────────────────────────────────────

    def start(self, summary: str) -> str:
        self.run_id = self.client.start_run(summary=summary, workflow_id=self.graph_name)
        return self.run_id

    def complete(self, summary: str) -> None:
        if self.run_id:
            self.client.complete_run(run_id=self.run_id, summary=summary)

    def fail(self, summary: str) -> None:
        self.error = summary
        if self.run_id:
            self.client.fail_run(run_id=self.run_id, error_summary=summary)

    def checkpoint_reached(self, checkpoint_id: str, state: Any = None) -> None:
        """Record that LangGraph saved a checkpoint. Reeprov cannot restore it."""
        if self.run_id:
            self.client.checkpoint_saved(self.run_id, checkpoint_id, state, metadata={"source_adapter": "langgraph"})

    def export_payload(self) -> dict[str, Any]:
        """The run as JSON for POST /api/ingest/import."""
        return _without_none({
            "adapter": "langgraph",
            "graph_name": self.graph_name,
            "run_id": self.run_id,
            "thread_id": self.thread_id,
            "error": self.error,
            "nodes": self.nodes,
        })

    # ── LangChain callbacks ──────────────────────────────────────────────────

    def on_chain_start(self, serialized: dict[str, Any] | None, inputs: Any, *, run_id: Any, parent_run_id: Any = None, tags: list[str] | None = None, metadata: dict[str, Any] | None = None, **kwargs: Any) -> None:
        if HIDDEN in (tags or []):
            self._hidden[str(run_id)] = self._visible(parent_run_id)
            return
        self._begin("node", kwargs.get("name") or (serialized or {}).get("name") or "node", run_id, parent_run_id, metadata, inputs)

    def on_chain_end(self, outputs: Any, *, run_id: Any, **_: Any) -> None:
        self._finish(run_id, "completed", outputs)

    def on_chain_error(self, error: BaseException, *, run_id: Any, **_: Any) -> None:
        # interrupt() pauses a graph by raising; that is not a failure.
        paused = any(cls.__name__ == "GraphBubbleUp" for cls in type(error).__mro__)
        self._finish(run_id, "completed" if paused else "failed", error)

    def on_tool_start(self, serialized: dict[str, Any] | None, input_str: str, *, run_id: Any, parent_run_id: Any = None, metadata: dict[str, Any] | None = None, **kwargs: Any) -> None:
        self._begin("tool", (serialized or {}).get("name") or kwargs.get("name") or "tool", run_id, parent_run_id, metadata, input_str)

    def on_tool_end(self, output: Any, *, run_id: Any, **_: Any) -> None:
        # A ToolNode turns an exception into a message with status "error".
        failed = getattr(output, "status", None) == "error"
        self._finish(run_id, "failed" if failed else "completed", getattr(output, "content", output))

    def on_tool_error(self, error: BaseException, *, run_id: Any, **_: Any) -> None:
        self._finish(run_id, "failed", error)

    def on_chat_model_start(self, serialized: dict[str, Any] | None, messages: list[list[Any]], *, run_id: Any, parent_run_id: Any = None, metadata: dict[str, Any] | None = None, **kwargs: Any) -> None:
        prompt = " | ".join(str(message.content) for batch in messages for message in batch)
        self._begin_model(serialized, prompt, run_id, parent_run_id, metadata, kwargs)

    def on_llm_start(self, serialized: dict[str, Any] | None, prompts: list[str], *, run_id: Any, parent_run_id: Any = None, metadata: dict[str, Any] | None = None, **kwargs: Any) -> None:
        self._begin_model(serialized, " | ".join(prompts), run_id, parent_run_id, metadata, kwargs)

    def on_llm_end(self, response: Any, *, run_id: Any, **_: Any) -> None:
        first = response.generations[0][0] if response.generations and response.generations[0] else None
        usage = getattr(getattr(first, "message", None), "usage_metadata", None) or {}
        self._finish(run_id, "completed", getattr(first, "text", ""), input_tokens=usage.get("input_tokens"), output_tokens=usage.get("output_tokens"))

    def on_llm_error(self, error: BaseException, *, run_id: Any, **_: Any) -> None:
        self._finish(run_id, "failed", error)

    # ── Records ──────────────────────────────────────────────────────────────

    def _visible(self, run_id: Any) -> str | None:
        key = str(run_id) if run_id else None
        return self._hidden.get(key, key) if key else None

    def _begin_model(self, serialized: Any, prompt: str, run_id: Any, parent_run_id: Any, metadata: dict[str, Any] | None, kwargs: dict[str, Any]) -> None:
        info = metadata or {}
        name = kwargs.get("name") or (serialized or {}).get("name") or "model"
        self._begin("model", name, run_id, parent_run_id, metadata, prompt, model=info.get("ls_model_name") or name, provider=info.get("ls_provider"))

    def _begin(self, kind: str, name: str, run_id: Any, parent_run_id: Any, metadata: dict[str, Any] | None, inputs: Any, **extra: Any) -> None:
        info = metadata or {}
        node = _without_none({
            "id": str(run_id),
            "name": str(name),
            "kind": kind,
            "parent_id": self._visible(parent_run_id),
            "started_at": _now(),
            "step": info.get("langgraph_step"),
            "input_summary": str(inputs)[:500],
            **extra,
        })
        with self._lock:
            self.thread_id = self.thread_id or info.get("thread_id")
            self._open[node["id"]] = node
            self.nodes.append(node)
        self._emit(node, "start")

    def _finish(self, run_id: Any, status: str, output: Any, **extra: Any) -> None:
        with self._lock:
            node = self._open.pop(str(run_id), None)
        if node:
            node.update(_without_none({"ended_at": _now(), "status": status, "output_summary": str(output)[:500], **extra}))
            self._emit(node, "end")

    def _emit(self, node: dict[str, Any], edge: str) -> None:
        """Same event ids and fields as the server gives an imported export_payload()."""
        if not self.run_id:
            return
        kind, start = node["kind"], edge == "start"
        failed = node.get("status") == "failed"
        prefix = {"node": "node", "tool": "tool_call", "model": "model_call"}[kind]
        outcome = "started" if start else "failed" if failed and kind != "model" else "completed"
        parent = node.get("parent_id") if start else node["id"]
        self.client.emit_trace_event(_without_none({
            "event_id": f"{self.run_id}:{node['id']}:{edge}",
            "run_id": self.run_id,
            "workflow_id": self.graph_name,
            "node_id": node["name"],
            "parent_event_id": f"{self.run_id}:{parent}:start" if parent else None,
            "timestamp": node["started_at"] if start else node["ended_at"],
            "event_type": f"{prefix}_{outcome}",
            "status": "started" if start else node["status"],
            "input_summary": node.get("input_summary") if start else None,
            "output_summary": None if start else node.get("output_summary"),
            "metadata": _without_none({
                "source_adapter": "langgraph",
                "source_node_id": node["id"],
                "name": node["name"],
                "thread_id": self.thread_id,
                "step": node.get("step"),
                "checkpoint_restorable": False,
                "tool_name": node["name"] if kind == "tool" else None,
                "model": node.get("model"),
                "provider": node.get("provider"),
                "input_tokens": node.get("input_tokens"),
                "output_tokens": node.get("output_tokens"),
            }),
        }))


def client_from_env() -> Any:
    from reeprov_client import ReeprovClient

    return ReeprovClient(
        url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
        ingest_key=os.environ["REEPROV_INGEST_KEY"],
        project_id=os.environ.get("REEPROV_PROJECT_ID", "langgraph-agent"),
        project_name="LangGraph example",
        workflow_id="triage",
    )
