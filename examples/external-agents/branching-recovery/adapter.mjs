/**
 * Branching and recovery reference agent — host adapter. Synthetic data.
 *
 * Steps
 *   0 load_order     tool  get_order                          read_only
 *   1 check_stock    tool  check_stock (bounded retry), then check_stock_replica (fallback)
 *     ── checkpoint "after_stock" (resume at step 2)
 *   2 choose_route   host logic only: reserve | backorder
 *   3 execute_route  tool  reserve_stock (bounded retry) | create_backorder    external_side_effect
 *   4 draft_message  model scripted/customer-writer-v1
 *   5 notify         tool  send_message                        external_side_effect
 *   6 report         host logic only
 */

export const IDENTITY = Object.freeze({ adapter_id: "example.branching-recovery", adapter_version: "1.0.0" });
export const STEPS = Object.freeze(["load_order", "check_stock", "choose_route", "execute_route", "draft_message", "notify", "report"]);

/** v1 sells the safety stock: the defect under test. */
export const BASELINE_POLICY = Object.freeze({ version: "v1", max_attempts: 2, use_replica: true, keep_safety_stock: false });

/** Calls a tool until it answers, at most `attempts` times. Only errors with a retryable code are repeated. */
async function withRetry(deps, request, attempts, log) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await deps.callTool({ ...request, args: { ...request.args, attempt } });
    } catch (error) {
      log.push({ tool: request.name, attempt, code: error.code });
      if (attempt >= attempts || !["TIMEOUT", "CONFLICT"].includes(error.code)) throw error;
    }
  }
}

const IMPL = [
  async (s, deps) => ({ ...s, order: await deps.callTool({ name: "get_order", args: { order_id: s.order_id }, sideEffect: "read_only" }) }),
  async (s, deps) => {
    const recovery = [...s.recovery];
    const args = { sku: s.order.sku };
    let stock;
    let source = "primary";
    try {
      stock = await withRetry(deps, { name: "check_stock", args, sideEffect: "read_only" }, s.policy.max_attempts, recovery);
    } catch (error) {
      if (!s.policy.use_replica || error.code !== "TIMEOUT") throw error;
      stock = await deps.callTool({ name: "check_stock_replica", args, sideEffect: "read_only" });
      source = "replica";
    }
    return { ...s, recovery, stock: { ...stock, source } };
  },
  async (s) => {
    const available = s.stock.on_hand - (s.policy.keep_safety_stock ? s.stock.safety_stock : 0);
    return { ...s, route: available >= s.order.quantity ? "reserve" : "backorder", available };
  },
  async (s, deps) => {
    const args = { order_id: s.order_id, sku: s.order.sku, quantity: s.order.quantity };
    if (s.route === "backorder") {
      return { ...s, action: await deps.callTool({ name: "create_backorder", args, sideEffect: "external_side_effect" }) };
    }
    const recovery = [...s.recovery];
    const action = await withRetry(deps, { name: "reserve_stock", args, sideEffect: "external_side_effect" }, s.policy.max_attempts, recovery);
    return { ...s, recovery, action };
  },
  async (s, deps) => {
    const reply = await deps.callModel({ provider: "scripted", model: "customer-writer-v1", prompt: `Tell the customer of ${s.order_id} what happens next.`, route: s.route });
    return { ...s, message: reply.text };
  },
  async (s, deps) => {
    await deps.callTool({ name: "send_message", args: { order_id: s.order_id, text: s.message }, sideEffect: "external_side_effect" });
    return s;
  },
  async (s) => ({
    ...s,
    report: { order_id: s.order_id, route: s.route, stock_source: s.stock.source, stock_after: s.route === "reserve" ? s.stock.on_hand - s.order.quantity : s.stock.on_hand, safety_stock_kept: s.route === "backorder" || s.stock.on_hand - s.order.quantity >= s.stock.safety_stock, failed_attempts: s.recovery.length, policy_version: s.policy.version },
  }),
];

/** Deterministic stand-in for a model. The live run and the fork sandbox both use it. */
export async function scriptedModel({ route }) {
  return { text: route === "reserve" ? "Your order is reserved and ships today." : "Your order is on backorder. We will write again when it ships." };
}

export function createHostAdapter() {
  return {
    identity: IDENTITY,
    contractVersion: "1.0",
    steps: STEPS,
    initialState: (input) => ({ order_id: input.order_id, policy: { ...BASELINE_POLICY, ...(input.policy ?? {}) }, recovery: [] }),
    supportsResume: ({ resume_step_index }) => resume_step_index === 0 || resume_step_index === 2,
    async run({ state, fromStepIndex, deps, hooks }) {
      let s = structuredClone(state);
      for (let i = fromStepIndex; i < STEPS.length; i++) {
        await hooks?.onStepStart?.(i, STEPS[i]);
        s = await IMPL[i](s, deps);
        await hooks?.onStepComplete?.(i, STEPS[i], structuredClone(s));
      }
      return { state: s, output: s.report };
    },
  };
}

/** Sandboxed answers for model calls that a fork makes and the recording does not have. */
export const createCandidateDependencies = () => ({ callModel: scriptedModel });

export default createHostAdapter;
