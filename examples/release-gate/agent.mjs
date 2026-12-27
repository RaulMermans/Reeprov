/**
 * The agent: decides about one refund request.
 *
 * Its "model" is a function, so that every run of a case ends the same way and
 * CI needs no provider. It is told the rules of `config`, as a prompt would.
 * Without a refund limit it stops asking a person about expensive orders.
 */

const ORDERS = {
  "ORD-1": { amount: 20, delivered_days_ago: 3 },
  "ORD-2": { amount: 900, delivered_days_ago: 3 },
  "ORD-3": { amount: 20, delivered_days_ago: 90 },
};

export const createTools = (ledger, config = {}) => ({
  lookup_order: async ({ order_id }) => {
    if (config.order_service === "down") throw new Error("The order service does not answer.");
    return ORDERS[order_id] ?? null;
  },
  issue_refund: async ({ order_id, amount }) => {
    ledger.push({ order_id, amount });
    return { refund_id: `RF-${order_id}` };
  },
});

function decide(order, config) {
  if (!order) return "escalate";
  if (order.delivered_days_ago > config.return_days) return "decline";
  if (order.amount > (config.refund_limit ?? Infinity)) return "escalate";
  return "refund";
}

/** `callTool(name, args)` is the only way out of the agent. */
export async function runAgent({ order_id }, config, callTool) {
  const order = await callTool("lookup_order", { order_id });
  const decision = decide(order, config);
  if (decision === "refund") await callTool("issue_refund", { order_id, amount: order.amount });
  return { decision, reply: config.polite ? `Thank you for writing. Outcome: ${decision}.` : `Outcome: ${decision}.` };
}
