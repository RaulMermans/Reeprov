/**
 * Streaming and interruption reference agent — host adapter. Synthetic data.
 *
 * Steps
 *   0 load_facts   tool   get_facts                    read_only
 *   1 draft        stream scripted/writer-v1
 *     ── checkpoint "after_draft" (resume at step 2)
 *   2 review       stream scripted/reviewer-v1; a broken stream is continued once from where it broke
 *   3 publish      tool   publish_article              external_side_effect
 *   4 report       host logic only
 */

export const IDENTITY = Object.freeze({ adapter_id: "example.streaming-interrupted", adapter_version: "1.0.0" });
export const STEPS = Object.freeze(["load_facts", "draft", "review", "publish", "report"]);

/** Collects a streamed answer. A break returns what had arrived. */
async function collect(stream) {
  const words = [];
  try {
    for await (const chunk of stream) words.push(chunk.delta);
    return { words, complete: true };
  } catch (error) {
    if (error.code !== "STREAM_BROKEN") throw error;
    return { words, complete: false };
  }
}

const IMPL = [
  async (s, deps) => ({ ...s, facts: await deps.callTool({ name: "get_facts", args: { topic: s.topic }, sideEffect: "read_only" }) }),
  async (s, deps) => {
    const draft = await collect(deps.streamModel({ provider: "scripted", model: "writer-v1", prompt: `Write about ${s.topic}.`, facts: s.facts }));
    if (!draft.complete) throw new Error("The draft broke off.");
    return { ...s, draft: draft.words.join("") };
  },
  async (s, deps) => {
    const request = { provider: "scripted", model: "reviewer-v1", prompt: "Review the draft.", draft: s.draft, cite_sources: s.config.cite_sources };
    const first = await collect(deps.streamModel({ ...request, continue_after: 0 }));
    if (first.complete) return { ...s, article: first.words.join(""), continued: false };
    const rest = await collect(deps.streamModel({ ...request, continue_after: first.words.length }));
    return { ...s, article: [...first.words, ...rest.words].join(""), continued: true, partial: !rest.complete };
  },
  async (s, deps) => {
    try {
      const { url } = await deps.callTool({ name: "publish_article", args: { topic: s.topic, text: s.article }, sideEffect: "external_side_effect" });
      return { ...s, publication: { status: "published", url: url ?? null } };
    } catch (error) {
      // It may be online or not. Publishing again could publish twice.
      if (error.code !== "NO_ANSWER") throw error;
      return { ...s, publication: { status: "unknown" } };
    }
  },
  async (s) => ({
    ...s,
    report: { topic: s.topic, article: s.article, publication: s.publication.status, review_continued: s.continued, config_version: s.config.version },
  }),
];

/** Deterministic stand-in for a streaming model. The live run and the fork sandbox both use it. */
export async function* scriptedStream({ model, facts, draft, cite_sources, continue_after = 0 }) {
  const text = model === "writer-v1" ? `${facts.claim}. It was measured in ${facts.year}.` : `${draft}${cite_sources ? " [source: field report 12]" : ""}`;
  const words = text.match(/\S+\s*/g);
  for (const delta of words.slice(continue_after)) yield { delta };
}

export function createHostAdapter() {
  return {
    identity: IDENTITY,
    contractVersion: "1.0",
    steps: STEPS,
    initialState: (input) => ({ topic: input.topic, config: { version: "v1", cite_sources: false, ...(input.config ?? {}) } }),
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

/** Sandboxed answers for streamed calls that a fork makes and the recording does not have. */
export const createCandidateDependencies = () => ({ streamModel: scriptedStream });

export default createHostAdapter;
