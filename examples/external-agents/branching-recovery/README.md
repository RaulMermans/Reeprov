# Branching and recovery: reference external agent (synthetic)

Fulfils one order. It retries a stock service twice, falls back to a replica, picks a branch, retries a reservation that conflicts, and writes to the customer. The "model" is a script.

- `adapter.mjs`: the host adapter. Resume points at steps 0 and 2. Policy `v1` sells the safety stock: the defect under test.
- `run-live.mjs`: live run. `ORDER_STOCK_OUTAGE` sets how often the stock service fails, `ORDER_POLICY` is JSON over the policy. Writes go to `./outbox`.
- `eval-suite.json`: deterministic assertions.

The fix, for `reeprov host-fork --checkpoint after_stock`:

```json
[{"mutation_id":"keep","mutation_type":"state_patch","target_identifier":"/policy/keep_safety_stock","description":"Keep the safety stock","mutated_value":true}]
```

`npm run test:replay` in the repository runs the whole sequence. Contract: [`docs/replay/host-contract.md`](../../../docs/replay/host-contract.md).
