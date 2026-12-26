# LangGraph

A callback handler for LangGraph in **Python 3.11 or newer**: [`reeprov_langgraph.py`](../../examples/connect/langgraph-agent/reeprov_langgraph.py). Copy the file into your project.

```bash
pip install reeprov-client langgraph==1.3.6 langchain-core==1.9.6
python run.py          # the example: a graph with a branch, a model call and a tool
python run.py --fail   # the other branch, whose tool raises
```

Hosted CI runs exactly this, from an empty environment, with a scripted model.

| Recorded | Not claimed |
| --- | --- |
| Nodes with their hierarchy, and only the branch that was taken | LangGraph.js, LangGraph Studio, other versions |
| Model calls, tool calls, errors, completion | Replay: callbacks are observation |
| That a checkpoint was reached | Restoring that checkpoint |

An interrupted graph (`GraphInterrupt`) is recorded as completed, not failed. If Reeprov cannot be reached, the graph still runs.

`handler.export()` returns the same run as JSON for [offline import](artifact-import.md).
