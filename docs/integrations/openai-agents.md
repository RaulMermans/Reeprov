# OpenAI Agents SDK

A `TracingProcessor` for the **Python** SDK: [`reeprov_openai_agents.py`](../../examples/connect/openai-agents-sdk/reeprov_openai_agents.py). Copy the file into your project.

```bash
pip install reeprov-client openai-agents==0.30.0
python run.py          # the example: a tool that fails once, a retry, a handoff
python run.py --fail   # the run exceeds its turn limit
```

Hosted CI runs exactly this through the real `Runner`, from an empty environment, with a scripted model.

| Recorded | Not claimed |
| --- | --- |
| One run per trace, with agent, turn and tool spans | The TypeScript Agents SDK, other versions |
| Tool failures, and which agent called the tool | Replay: spans are observation |
| Handoffs between agents, and agents used as tools | Model calls of a live provider. A scripted model emits no generation span |

A tool or an inner agent may fail while the run succeeds. The run fails only when its outermost agent does. If Reeprov cannot be reached, the agent still runs.
