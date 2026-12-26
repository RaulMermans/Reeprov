import { HOST_CONTRACT_VERSION } from "../../../packages/client-typescript/src/host";

export const HOST_RUNNER_ID = "reeprov-host-runner@1.0.0";

/** What this runner does for a host adapter. Printed by `reeprov host-describe`. */
export const HOST_RUNNER_CAPABILITIES = {
  runner: HOST_RUNNER_ID,
  contract_version: HOST_CONTRACT_VERSION,
  languages: ["javascript", "typescript"],
  dependencies: ["callModel", "callTool", "streamModel"],
  replay: { verification: ["EXACT", "ALLOW_PARTIAL"], live_calls: "never", recorded_failures: "raised as HostCallError" },
  fork: { mutations: ["state_patch", "tool_result_override"], side_effects: "never executed", candidate_model: "optional export of the adapter module" },
  isolation: "Node network and subprocess APIs are intercepted in-process. The operating system isolates nothing.",
} as const;
