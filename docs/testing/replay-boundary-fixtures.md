# Replay Boundary Fixtures & Offline Substitution Proof

> **Verification Standard:** High-fidelity execution capture is proven by its ability to deterministically replay an autonomous multi-turn agent workflow completely offline, without live model, tool, or retrieval connectivity.

---

## 1. The Reference Vertical Slice Agent

To prove replay fidelity across all boundary types simultaneously, Reeprov implements a canonical multi-turn agent workflow: the **Customer Support Triage Agent** (tested in [`verticalSliceAndOfflineProof.test.ts`](../../../lib/core/capture/__tests__/verticalSliceAndOfflineProof.test.ts)).

### Scenario Walkthrough

The agent processes a user inquiry: *"What is customer cus_1001's current balance and our refund policy?"*

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Agent
    participant Harness as Capture / Replay Harness
    participant Model as Claude 3.5 Sonnet
    participant VectorDB as Vector Retrieval
    participant Tool as Customer DB Tool

    User->>Agent: "What is customer cus_1001's balance and refund policy?"
    Agent->>Harness: 1. Model Call (Planning)
    Harness-->>Model: [Live or Substituted]
    Model-->>Agent: Plan: Search policy, fetch account
    Agent->>Harness: 2. Retrieval Call ("search_policy")
    Harness-->>VectorDB: [Live or Substituted]
    VectorDB-->>Agent: Candidate doc: "Standard Refund Policy" (score: 0.96)
    Agent->>Harness: 3. Model Call (Tool Selection)
    Harness-->>Model: [Live or Substituted]
    Model-->>Agent: Action: call get_customer_account(cus_1001)
    Agent->>Harness: 4. Tool Call ("get_customer_account")
    Harness-->>Tool: [Live or Substituted]
    Tool-->>Agent: Result: { customerId: "cus_1001", balance: 150, currency: "USD" }
    Agent->>Harness: 5. Model Call (Synthesis)
    Harness-->>Model: [Live or Substituted]
    Model-->>Agent: "Your balance is 150 USD. Per company policy, refunds..."
    Agent->>User: Final Answer
```

---

## 2. The Canonical Fixture: `fixture-h-vertical-slice.json`

Generated automatically and located at [`tests/fixtures/canonical/fixture-h-vertical-slice.json`](../../../tests/fixtures/canonical/fixture-h-vertical-slice.json), this fixture represents a complete, schema-validated [`RunArtifact`](../../../lib/core/contracts/runArtifact.ts) conforming to schema `1.0.0-alpha`.

### Key Fixture Properties

- **`identity.run_id`:** `"run_vertical_slice_ref_001"`
- **`boundaries`:** 5 distinct execution boundaries (3 model calls, 1 retrieval call, 1 tool call)
- **`models`:** 3 model invocation records with token attributions, cost, and latency
- **`retrieval`:** 1 vector search record linking candidate chunk `chk_01` to model context
- **`tools`:** 1 tool invocation record with normalized input argument hashes and structured output
- **`context`:** 3 materialized `ContextSnapshot` records linking prompt items to source provenance and token counts
- **`replayability`:** 100% of boundaries marked as `REPLAYABLE_RECORDED`

---

## 3. The Offline Replay Proof

The test suite in [`verticalSliceAndOfflineProof.test.ts`](../../../lib/core/capture/__tests__/verticalSliceAndOfflineProof.test.ts) provides formal proof of deterministic offline substitution:

```typescript
// Every dependency is answered by the BoundaryResolver; a live call would throw.
const result = await new ReplayRuntime().replay(
  recordedArtifact,
  (adapter) => runSupportTriageAgent(adapter.getDependencies(), query),
  { mode: "STRICT_OFFLINE" },
);
expect(result.status).toBe("MATCHED");
expect(result.boundaries_substituted).toBe(5);
```

The first call that differs from the recording ends the replay. The [replay contract](../replay/host-contract.md) lists every classification.

The checked-in fixtures are never written by a test run. `npm run fixtures:regenerate` rewrites them; review the diff before you commit it.

---

## 4. Overhead & Performance Benchmarking

Capture instrumentation performance is monitored via [`lib/core/capture/benchmark.ts`](../../../lib/core/capture/benchmark.ts):

- **Capture Runtime Overhead:** ~0.5ms to 1.5ms per boundary (including canonicalization, SHA-256 hashing, and secret redaction).
- **Deduplication Ratio:** Up to 10x-50x storage savings across long-running multi-turn dialogs sharing large system prompts or common document chunks.
- **Inline Fast-Path:** Payloads under 4KB bypass external blob storage for zero-disk-overhead operations.
