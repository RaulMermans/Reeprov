/**
 * A host whose behaviour is data, so that every case of the divergence corpus
 * is a small, readable edit of one agent. It goes through the public contract.
 */
import type { HostDependencies, ReeprovHostAdapter } from "@/packages/client-typescript/src/index";

export interface Call {
  tool?: string;
  model?: string;
  stream?: string;
  /** Stop reading the stream after this many chunks. */
  take?: number;
  args?: Record<string, unknown>;
  sideEffect?: "read_only" | "external_side_effect";
  /** The host catches a failure of this call and goes on. */
  catches?: boolean;
  /** Leaves the injected dependencies and uses the network itself. */
  fetch?: string;
}
export interface Step { id: string; calls: Call[]; set?: Record<string, unknown> }
export interface Program { version: string; steps: Step[]; output: Record<string, unknown> }

export const BASELINE: Program = {
  version: "1.0.0",
  steps: [
    { id: "plan", calls: [{ model: "planner", args: { prompt: "Plan the transfer." } }] },
    {
      id: "fetch",
      calls: [
        { tool: "get_account", args: { id: 7, fields: ["balance", "owner"] } },
        { tool: "get_limits", args: { id: 7, attempt: 1 }, catches: true },
        { tool: "get_limits", args: { id: 7, attempt: 2 } },
      ],
    },
    { id: "decide", calls: [], set: { route: "approve" } },
    { id: "act", calls: [{ tool: "transfer", args: { amount: 50 }, sideEffect: "external_side_effect" }] },
    { id: "explain", calls: [{ stream: "writer", args: { prompt: "Explain the transfer." } }] },
    { id: "report", calls: [] },
  ],
  output: { decision: "approved" },
};

/** Live answers, used once to make the frozen recording. */
export const LIVE = {
  callModel: async () => "Fetch, decide, transfer.",
  async *streamModel() { yield* ["Transferred ", "50 ", "euro."]; },
  async callTool({ name, args }: { name: string; args: unknown }) {
    if (name === "get_account") return { balance: 120, owner: "synthetic" };
    if (name === "transfer") return { id: "T-1" };
    if ((args as { attempt: number }).attempt === 1) throw Object.assign(new Error("Limits service timed out."), { code: "TIMEOUT" });
    return { limit: 100 };
  },
};

async function perform(call: Call, deps: HostDependencies): Promise<[string, unknown]> {
  if (call.fetch) return ["fetch", await fetch(call.fetch).then((r) => r.status)];
  if (call.tool) return [call.tool, await deps.callTool({ name: call.tool, args: call.args, sideEffect: call.sideEffect })];
  if (call.model) return [call.model, await deps.callModel({ provider: "scripted", model: call.model, ...call.args })];
  const chunks: unknown[] = [];
  for await (const chunk of deps.streamModel({ provider: "scripted", model: call.stream!, ...call.args })) {
    chunks.push(chunk);
    if (chunks.length === call.take) break;
  }
  return [call.stream!, chunks];
}

export function corpusHost(program: Program): ReeprovHostAdapter {
  return {
    identity: { adapter_id: "corpus.transfer", adapter_version: program.version },
    steps: program.steps.map((s) => s.id),
    initialState: () => ({ results: {} }),
    supportsResume: () => true,
    async run({ state, fromStepIndex, deps, hooks }) {
      let s = structuredClone(state) as Record<string, unknown> & { results: Record<string, unknown> };
      for (let i = fromStepIndex; i < program.steps.length; i++) {
        const step = program.steps[i]!;
        await hooks?.onStepStart?.(i, step.id);
        for (const call of step.calls) {
          try {
            const [name, result] = await perform(call, deps);
            s = { ...s, results: { ...s.results, [name]: result } };
          } catch (error) {
            if (!call.catches) throw error;
          }
        }
        s = { ...s, ...step.set };
        await hooks?.onStepComplete?.(i, step.id, structuredClone(s));
      }
      return { state: s, output: program.output };
    },
  };
}
