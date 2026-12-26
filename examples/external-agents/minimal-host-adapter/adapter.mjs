/** The smallest useful host adapter: one tool call, one model call, no framework. */
export function createHostAdapter() {
  const steps = ["look_up", "answer"];
  return {
    identity: { adapter_id: "example.minimal", adapter_version: "1.0.0" },
    steps,
    initialState: (input) => ({ city: input.city }),
    supportsResume: ({ resume_step_index }) => resume_step_index === 0,
    async run({ state, deps, hooks }) {
      const s = { ...state };
      await hooks?.onStepStart?.(0, steps[0]);
      s.weather = await deps.callTool({ name: "get_weather", args: { city: s.city }, sideEffect: "read_only" });
      await hooks?.onStepComplete?.(0, steps[0], s);
      await hooks?.onStepStart?.(1, steps[1]);
      s.answer = await deps.callModel({ provider: "scripted", model: "v1", prompt: `Weather in ${s.city}: ${s.weather.celsius} C. Coat?` });
      await hooks?.onStepComplete?.(1, steps[1], s);
      return { state: s, output: { answer: s.answer } };
    },
  };
}
