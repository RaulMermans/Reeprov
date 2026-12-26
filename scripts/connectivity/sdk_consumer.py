"""Uses the installed reeprov-client as an external project would. Prints one JSON line."""

import json
import sys

from reeprov_client import ReeprovClient, ReeprovError

mode, run_id = sys.argv[1:3]


def event(node_id):
    return {
        "event_id": f"{run_id}:same", "run_id": run_id, "workflow_id": "main", "timestamp": "2026-01-01T00:00:00Z",
        "event_type": "node_completed", "status": "completed", "node_id": node_id,
    }


def outcome(call, *args, **kwargs):
    """What the caller of an SDK method learns: a returned acknowledgement or a raised error."""
    try:
        return {"ack": call(*args, **kwargs)}
    except Exception as error:
        return {"error": {"name": type(error).__name__, "status": getattr(error, "status", None), "known": isinstance(error, ReeprovError)}}


report = {}
if mode == "contract":
    client = ReeprovClient(fail_open=False)
    client.start_run(summary="SDK contract", run_id=run_id)
    report["first"] = outcome(client.emit_trace_event, event("original"))
    report["duplicate"] = outcome(client.emit_trace_event, event("original"))
    report["conflict"] = outcome(client.emit_trace_event, event("changed"))
    report["model"] = outcome(client.model_call_completed, run_id, model="scripted", provider="local", prompt="p", response="r", input_tokens=3, output_tokens=2)
    report["tool"] = outcome(client.tool_call_completed, run_id, tool_name="lookup_account", arguments={"name": "lookup_account"}, output={"active": True})
    report["failedTool"] = outcome(client.tool_call_completed, run_id, tool_name="page_on_call", arguments={"name": "page_on_call"}, error="pager unavailable")
    client.complete_run(run_id=run_id, summary="done")
elif mode == "error":
    report["failClosed"] = outcome(ReeprovClient(fail_open=False).start_run, summary="refused", run_id=run_id)
    report["failOpen"] = outcome(ReeprovClient(fail_open=True).start_run, summary="refused", run_id=run_id)
elif mode == "checkpoint":
    client = ReeprovClient(fail_open=False)
    client.start_run(summary="Checkpoint and handoff", run_id=run_id)
    report["handoff"] = outcome(client.record_handoff, run_id, from_agent_id="triage", to_agent_id="billing")
    report["checkpoint"] = outcome(client.register_checkpoint, run_id, checkpoint_id="after_triage", state={"route": "billing"}, step_id="triage", resume_step_index=1, adapter_id="consumer", adapter_version="1")
    client.complete_run(run_id=run_id, summary="done")
print(json.dumps(report))
