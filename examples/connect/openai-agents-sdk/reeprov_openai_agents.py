"""OpenAI Agents SDK TracingProcessor adapter. Fail-open."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


try:
    from agents.tracing.processor_interface import TracingProcessor as _TracingProcessor
except ImportError:
    class _TracingProcessor:  # type: ignore[no-redef]
        pass


class ReeprovTracingProcessor(_TracingProcessor):
    """Implements the public TracingProcessor surface used by openai-agents."""

    def __init__(self, client: Any, *, agent_name: str = "agent") -> None:
        self.client = client
        self.agent_name = agent_name
        self.run_id: str | None = None
        self.spans: list[dict[str, Any]] = []

    def on_trace_start(self, trace: Any) -> None:
        self.run_id = self.client.start_run(summary=f"OpenAI Agents {getattr(trace, 'name', self.agent_name)}")

    def on_trace_end(self, trace: Any) -> None:
        if self.run_id:
            self.client.complete_run(run_id=self.run_id, summary="agents sdk complete")

    def on_span_start(self, span: Any) -> None:
        self.spans.append({
            "id": str(getattr(span, "span_id", getattr(span, "id", f"span-{len(self.spans)}"))),
            "name": str(getattr(span, "name", "span")),
            "type": _span_type(span),
            "parent_id": str(getattr(span, "parent_id", "") or "") or None,
            "started_at": _now(),
        })

    def on_span_end(self, span: Any) -> None:
        span_id = str(getattr(span, "span_id", getattr(span, "id", "")))
        match = next((item for item in self.spans if item["id"] == span_id), None)
        if not match:
            return
        match["ended_at"] = _now()
        error = getattr(span, "error", None)
        if error:
            match["error"] = str(error)
        if not self.run_id:
            return
        try:
            event_type = "model_call_completed" if match["type"] == "generation" else "tool_call_completed" if match["type"] == "function" else "node_completed"
            if match.get("error"):
                event_type = "error"
            self.client.emit_trace_event({
                "event_id": f"{self.run_id}:{match['id']}:end",
                "run_id": self.run_id,
                "workflow_id": self.agent_name,
                "node_id": match["id"],
                "timestamp": match.get("ended_at") or _now(),
                "event_type": event_type,
                "status": "failed" if match.get("error") else "completed",
                "metadata": {"source_adapter": "openai-agents", "span_type": match["type"]},
            })
        except Exception:
            return

    def shutdown(self) -> None:
        return

    def force_flush(self) -> None:
        return

    def export_payload(self) -> dict[str, Any]:
        return {"adapter": "openai-agents", "agent_name": self.agent_name, "run_id": self.run_id, "spans": self.spans}


def _span_type(span: Any) -> str:
    span_data = getattr(span, "span_data", None) or getattr(span, "data", None)
    name = str(getattr(span_data, "type", getattr(span, "name", ""))).lower()
    if "generation" in name or "response" in name:
        return "generation"
    if "function" in name or "tool" in name:
        return "function"
    if "handoff" in name:
        return "handoff"
    if "guardrail" in name:
        return "guardrail"
    if "agent" in name:
        return "agent"
    return "custom"


def client_from_env():
    from reeprov_client import ReeprovClient

    return ReeprovClient(
        url=os.environ.get("REEPROV_URL", "http://127.0.0.1:3000"),
        ingest_key=os.environ["REEPROV_INGEST_KEY"],
        project_id=os.environ.get("REEPROV_PROJECT_ID", "openai-agents-example"),
        project_name="OpenAI Agents example",
        workflow_id="main",
    )
