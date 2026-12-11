#!/usr/bin/env python3
"""OpenAI Agents SDK example with a deterministic local model. No paid API key required."""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass

from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "packages" / "client-python" / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from reeprov_openai_agents import ReeprovTracingProcessor, client_from_env  # noqa: E402


@dataclass
class FakeSpan:
    span_id: str
    name: str
    parent_id: str | None = None
    error: str | None = None
    span_data: object | None = None


@dataclass
class SpanData:
    type: str


def run_with_sdk() -> dict:
    from agents import Agent, Runner, function_tool, set_tracing_disabled, add_trace_processor
    try:
        from agents.models.fake import FakeModel as ModelDouble
        model = ModelDouble()
    except ImportError:
        from agents.testing import ScriptedModel, assistant_message, function_call
        model = ScriptedModel([
            [function_call("lookup_account", {"account": "acct-1"}, call_id="call_lookup")],
            [assistant_message("account is active")],
        ])

    processor = ReeprovTracingProcessor(client_from_env(), agent_name="Triage")
    add_trace_processor(processor)
    set_tracing_disabled(False)

    @function_tool
    def lookup_account(account: str) -> str:
        return "active" if account else "missing"

    agent = Agent(
        name="Triage",
        instructions="Classify the ticket then call lookup_account.",
        tools=[lookup_account],
        model=model,
    )
    result = Runner.run_sync(agent, "reset password for acct-1")
    return {"ok": True, "run_id": processor.run_id, "output": str(result), "export": processor.export_payload()}


def run_processor_contract() -> dict:
    """Exercises the public processor methods when openai-agents is not installed."""
    processor = ReeprovTracingProcessor(client_from_env(), agent_name="Triage")
    processor.on_trace_start(type("Trace", (), {"name": "Triage"})())
    processor.on_span_start(FakeSpan("agent", "Triage", span_data=SpanData("agent")))
    processor.on_span_end(FakeSpan("agent", "Triage", span_data=SpanData("agent")))
    processor.on_span_start(FakeSpan("gen", "generation", "agent", span_data=SpanData("generation")))
    processor.on_span_end(FakeSpan("gen", "generation", "agent", span_data=SpanData("generation")))
    processor.on_span_start(FakeSpan("tool", "lookup_account", "agent", span_data=SpanData("function")))
    processor.on_span_end(FakeSpan("tool", "lookup_account", "agent", span_data=SpanData("function")))
    processor.on_trace_end(type("Trace", (), {"name": "Triage"})())
    return {"ok": True, "run_id": processor.run_id, "export": processor.export_payload(), "mode": "processor_contract"}


def main() -> int:
    try:
        payload = run_with_sdk()
        payload["mode"] = "openai-agents-sdk"
    except ImportError:
        payload = run_processor_contract()
    except Exception as exc:
        payload = {"ok": False, "error": str(exc)}
        print(json.dumps(payload))
        return 1
    print(json.dumps(payload))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
