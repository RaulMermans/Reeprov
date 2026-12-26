"""OpenAI Agents SDK (Python) tracing adapter for Reeprov. Copy this file next to your agent.

    from agents import set_trace_processors
    set_trace_processors([ReeprovTracingProcessor(client)])

set_trace_processors replaces the SDK's own exporter, so traces go to Reeprov
only. Use add_trace_processor to keep both.

Every trace becomes one Reeprov run with its agents, model calls, tool calls,
handoffs and guardrails. It is observation: nothing here can be replayed.
Telemetry never stops the agent.
"""

from __future__ import annotations

import json
import os
import threading
from datetime import datetime, timezone
from typing import Any

from agents.tracing.processor_interface import TracingProcessor


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _without_none(values: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in values.items() if value is not None}


def _text(value: Any) -> str | None:
    if value is None:
        return None
    return (value if isinstance(value, str) else json.dumps(value, default=str))[:500]


class _Run:
    def __init__(self, run_id: str, trace: Any) -> None:
        self.run_id = run_id
        self.trace_id = trace.trace_id
        self.name = trace.name
        self.spans: list[dict[str, Any]] = []
        self.by_id: dict[str, dict[str, Any]] = {}
        self.error: str | None = None


class ReeprovTracingProcessor(TracingProcessor):
    def __init__(self, client: Any, *, workflow_id: str = "openai-agents") -> None:
        self.client = client
        self.workflow_id = workflow_id
        self.run_id: str | None = None  # The run of the trace that started last.
        self._runs: dict[str, _Run] = {}
        self._finished: list[_Run] = []
        self._lock = threading.Lock()

    def on_trace_start(self, trace: Any) -> None:
        run_id = self.client.start_run(summary=f"OpenAI Agents: {trace.name}", run_id=trace.trace_id, workflow_id=self.workflow_id)
        with self._lock:
            self.run_id = run_id
            self._runs[trace.trace_id] = _Run(run_id, trace)

    def on_trace_end(self, trace: Any) -> None:
        with self._lock:
            run = self._runs.pop(trace.trace_id, None)
            if run:
                self._finished = [*self._finished[-9:], run]
        if not run:
            return
        if run.error:
            self.client.fail_run(run_id=run.run_id, error_summary=run.error)
        else:
            self.client.complete_run(run_id=run.run_id, summary=f"{run.name} completed")

    def on_span_start(self, span: Any) -> None:
        run = self._runs.get(span.trace_id)
        if not run:
            return
        parent = run.by_id.get(span.parent_id) if span.parent_id else None
        record = self._describe(span, parent)
        with self._lock:
            run.by_id[span.span_id] = record
            run.spans.append(record)
        # A handoff knows its target only when it ends.
        if record["type"] != "handoff":
            self._emit(run, record, "start")

    def on_span_end(self, span: Any) -> None:
        run = self._runs.get(span.trace_id)
        record = run.by_id.get(span.span_id) if run else None
        if not run or not record:
            return
        record.update(self._describe(span, run.by_id.get(span.parent_id) if span.parent_id else None))
        record["ended_at"] = span.ended_at or _now()
        if span.error:
            detail = (span.error.get("data") or {}).get("error")
            record["error"] = f"{span.error.get('message', 'error')}{f': {detail}' if detail else ''}"
            # A tool may fail and the agent recover. An error on the outermost agent ends the run.
            if record["type"] == "agent" and not self._inside(run, record, "function"):
                run.error = record["error"]
        self._emit(run, record, "start" if record["type"] == "handoff" else "end")

    def shutdown(self) -> None:
        return

    def force_flush(self) -> None:
        return

    def export_payload(self) -> dict[str, Any]:
        """The last finished trace as JSON for POST /api/ingest/import."""
        run = self._finished[-1]
        return _without_none({
            "adapter": "openai-agents",
            "agent_name": self.workflow_id,
            "trace_id": run.trace_id,
            "run_id": run.run_id,
            "error": run.error,
            "spans": run.spans,
        })

    @staticmethod
    def _inside(run: _Run, record: dict[str, Any], kind: str) -> bool:
        parent = run.by_id.get(record.get("parent_id") or "")
        while parent:
            if parent["type"] == kind:
                return True
            parent = run.by_id.get(parent.get("parent_id") or "")
        return False

    @staticmethod
    def _describe(span: Any, parent: dict[str, Any] | None) -> dict[str, Any]:
        data = span.span_data
        kind = data.type if data.type in ("agent", "function", "handoff", "guardrail") else "generation" if data.type in ("generation", "response") else "custom"
        # An agent's name is its declared identity: handoffs refer to it.
        agent = data.name if kind == "agent" else (parent or {}).get("agent")
        response = getattr(data, "response", None)
        usage = getattr(data, "usage", None) or {}
        if response is not None and getattr(response, "usage", None):
            usage = {"input_tokens": response.usage.input_tokens, "output_tokens": response.usage.output_tokens}
        has_content = kind in ("function", "generation")
        return _without_none({
            "id": span.span_id,
            "name": str(getattr(data, "name", None) or data.type),
            "type": kind,
            "parent_id": span.parent_id,
            "agent": agent,
            "started_at": span.started_at or _now(),
            "input_summary": _text(getattr(data, "input", None)) if has_content else None,
            "output_summary": _text(getattr(data, "output", None)) if has_content else None,
            "model": (getattr(data, "model", None) or getattr(response, "model", None) or "unknown") if kind == "generation" else None,
            "provider": "openai-agents" if kind == "generation" else None,
            "input_tokens": usage.get("input_tokens") if kind == "generation" else None,
            "output_tokens": usage.get("output_tokens") if kind == "generation" else None,
            "from_agent": getattr(data, "from_agent", None),
            "to_agent": getattr(data, "to_agent", None),
        })

    def _emit(self, run: _Run, record: dict[str, Any], edge: str) -> None:
        """Same event ids and fields as the server gives an imported export_payload()."""
        kind, failed, start = record["type"], "error" in record, edge == "start"
        if kind == "handoff":
            event_type, status = "agent_handoff", "failed" if failed else "completed"
        else:
            prefix = {"function": "tool_call", "generation": "model_call"}.get(kind, "node")
            status = "started" if start else "failed" if failed else "completed"
            event_type = f"{prefix}_{'completed' if kind == 'generation' and failed else status}"
        parent = record.get("parent_id") if start else record["id"]
        self.client.emit_trace_event(_without_none({
            "event_id": f"{run.run_id}:{record['id']}:{edge}",
            "run_id": run.run_id,
            "workflow_id": self.workflow_id,
            "node_id": record["name"],
            "agent_id": record.get("agent"),
            "parent_event_id": f"{run.run_id}:{parent}:start" if parent else None,
            "timestamp": record["started_at"] if start else record["ended_at"],
            "event_type": event_type,
            "status": status,
            "input_summary": record.get("input_summary") if start and kind != "handoff" else None,
            "output_summary": None if start else record.get("output_summary") or record.get("error"),
            "metadata": _without_none({
                "source_adapter": "openai-agents",
                "source_node_id": record["id"],
                "span_type": kind,
                "name": record["name"],
                "error_message": record.get("error"),
                "tool_name": record["name"] if kind == "function" else None,
                "model": record.get("model"),
                "provider": record.get("provider"),
                "input_tokens": record.get("input_tokens"),
                "output_tokens": record.get("output_tokens"),
                "from_agent_id": record.get("from_agent"),
                "to_agent_id": record.get("to_agent"),
            }),
        }))


def client_from_env() -> Any:
    from reeprov_client import ReeprovClient

    return ReeprovClient(
        url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
        ingest_key=os.environ["REEPROV_INGEST_KEY"],
        project_id=os.environ.get("REEPROV_PROJECT_ID", "openai-agents-example"),
        project_name="OpenAI Agents example",
        workflow_id="openai-agents",
    )
