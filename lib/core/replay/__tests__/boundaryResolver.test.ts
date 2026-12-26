import { describe, it, expect, beforeEach } from "vitest";
import { BoundaryResolver, outputOrThrow } from "../resolver";
import { normalizeBoundary } from "../../capture/normalizeBoundary";
import { InMemoryContentStore, setContentStore } from "../../capture/contentStore";
import type { ExecutionBoundary } from "../../contracts/replay";

describe("BoundaryResolver", () => {
  let contentStore: InMemoryContentStore;

  beforeEach(() => {
    contentStore = new InMemoryContentStore();
    setContentStore(contentStore);
  });

  async function createMockBoundaries(): Promise<ExecutionBoundary[]> {
    const b1 = await normalizeBoundary({
      runId: "run_replay_test",
      sequenceIndex: 0,
      boundaryType: "model_call",
      name: "openai/gpt-4o",
      input: { prompt: "Calculate 2+2" },
      output: { text: "4" },
      declaredSideEffectClass: "read_only",
    });

    const b2 = await normalizeBoundary({
      runId: "run_replay_test",
      sequenceIndex: 1,
      boundaryType: "tool_call",
      name: "get_user_info",
      input: { userId: "user_42" },
      output: { name: "Bob", plan: "pro" },
      declaredSideEffectClass: "read_only",
    });

    const b3 = await normalizeBoundary({
      runId: "run_replay_test",
      sequenceIndex: 2,
      boundaryType: "retrieval_service",
      name: "docs_search:search",
      input: { query: "How to reset password?" },
      output: { results: [{ id: "doc_1", content: "Go to settings." }] },
      declaredSideEffectClass: "read_only",
    });

    return [b1, b2, b3];
  }

  const model = (prompt: string) => ({ expectedType: "model_call" as const, name: "openai/gpt-4o", input: { prompt } });
  const tool = { expectedType: "tool_call" as const, name: "get_user_info", input: { userId: "user_42" } };

  it("answers recorded model, tool and retrieval calls in order", async () => {
    const resolver = new BoundaryResolver(await createMockBoundaries());
    expect((await resolver.resolve(model("Calculate 2+2"))).output).toEqual({ text: "4" });
    expect((await resolver.resolve(tool)).output).toEqual({ name: "Bob", plan: "pro" });
    const retrieved = await resolver.resolve({ expectedType: "retrieval_service", name: "docs_search:search", input: { query: "How to reset password?" } });
    expect(retrieved.output).toEqual({ results: [{ id: "doc_1", content: "Go to settings." }] });
    expect(resolver.hasRemaining()).toBe(false);
    expect(resolver.getSubstitutedCount()).toBe(3);
  });

  it("refuses a changed input", async () => {
    const resolver = new BoundaryResolver(await createMockBoundaries());
    await expect(resolver.resolve(model("Calculate 5+5 instead"))).rejects.toMatchObject({ divergenceType: "INPUT_HASH_MISMATCH" });
  });

  it("refuses a call out of order and says where it was recorded", async () => {
    const resolver = new BoundaryResolver(await createMockBoundaries());
    await expect(resolver.resolve(tool)).rejects.toMatchObject({
      divergenceType: "BOUNDARY_TYPE_MISMATCH", details: { requestedCallRecordedAt: 1 },
    });
  });

  it("answers a destructive call from the recording and never executes it", async () => {
    const recorded = await normalizeBoundary({
      runId: "run_replay_danger", sequenceIndex: 0, boundaryType: "tool_call", name: "delete_user_account",
      input: { userId: "user_42" }, output: { deleted: true }, declaredSideEffectClass: "destructive",
    });
    const call = { expectedType: "tool_call" as const, name: "delete_user_account", input: { userId: "user_42" } };
    await expect(new BoundaryResolver([recorded]).resolve({ ...call, sideEffectIntent: "execute_live" }))
      .rejects.toMatchObject({ divergenceType: "SIDE_EFFECT_ATTEMPT_BLOCKED" });
    expect(await new BoundaryResolver([recorded]).resolve(call)).toMatchObject({ output: { deleted: true }, sideEffectSubstituted: true });
  });

  it("returns a recorded failure as a failure", async () => {
    const recorded = await normalizeBoundary({
      runId: "run_replay_error", sequenceIndex: 0, boundaryType: "model_call", name: "openai/gpt-4o",
      input: { prompt: "Hello" }, error: { message: "Model timeout", code: "TIMEOUT" },
    });
    const response = await new BoundaryResolver([recorded]).resolve(model("Hello"));
    expect(response.failure).toEqual({ message: "Model timeout", code: "TIMEOUT" });
    expect(() => outputOrThrow(response)).toThrow("Model timeout");
  });

  it("refuses a call whose response was never captured", async () => {
    const recorded = await normalizeBoundary({
      runId: "run_replay_unavail", sequenceIndex: 0, boundaryType: "model_call", name: "openai/gpt-4o", input: { prompt: "Hello" },
    });
    await expect(new BoundaryResolver([recorded]).resolve(model("Hello"))).rejects.toMatchObject({ divergenceType: "MISSING_PAYLOAD" });
  });
});
