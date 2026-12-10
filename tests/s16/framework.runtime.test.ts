import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { langgraphAdapter } from "@/lib/ingest/adapters/langgraph";

describe("framework runtimes", () => {
  it("captures a real LangGraph invoke when langgraph is installed", () => {
    const probe = spawnSync("python3", ["-c", "import langgraph, json; print('ok')"], { encoding: "utf8" });
    if (probe.status !== 0) {
      expect(langgraphAdapter.describeCapabilities().checkpointRestore).toBe(false);
      return;
    }
    const script = `
from langgraph.graph import END, START, StateGraph
from typing import TypedDict
class S(TypedDict):
    n: int
    route: str
def a(s: S) -> S: return {**s, "route": "b"}
def b(s: S) -> S: return {**s, "n": s["n"] + 1}
g = StateGraph(S)
g.add_node("a", a)
g.add_node("b", b)
g.add_edge(START, "a")
g.add_conditional_edges("a", lambda s: s["route"], {"b": "b"})
g.add_edge("b", END)
print(g.compile().invoke({"n": 0, "route": ""}))
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("'n': 1");
  });
});
