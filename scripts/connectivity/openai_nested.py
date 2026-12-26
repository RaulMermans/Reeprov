"""An agent that calls another agent as a tool, and the inner one fails. Prints the run id."""

from agents import Agent, Runner, function_tool, set_trace_processors
from agents.testing import ScriptedModel, assistant_message, function_call
from reeprov_openai_agents import ReeprovTracingProcessor, client_from_env


@function_tool
def lookup_account(account: str) -> str:
    """Return the status of an account."""
    return "active"


processor = ReeprovTracingProcessor(client_from_env(), workflow_id="nested")
set_trace_processors([processor])
inner = Agent(name="Researcher", tools=[lookup_account], model=ScriptedModel([[function_call("lookup_account", {"account": "acct-1"}, call_id="i1")], [assistant_message("active")]]))
broken = Agent(name="Broken", model=ScriptedModel([]))
outer = Agent(
    name="Lead",
    tools=[inner.as_tool("ask_researcher", "Ask"), broken.as_tool("ask_broken", "Ask")],
    model=ScriptedModel([
        [function_call("ask_researcher", {"input": "status?"}, call_id="o1")],
        [function_call("ask_broken", {"input": "status?"}, call_id="o2")],
        [assistant_message("done")],
    ]),
)
assert Runner.run_sync(outer, "check").final_output == "done"
print(processor.run_id)
