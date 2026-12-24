/**
 * Evaluator Adapters Registry.
 */

import type { EvaluatorAdapter } from "./contracts";
import type { GraderType } from "../../contracts/evals";
import type { EvalDefinition } from "../../contracts/evalDefinitions";
import { DeterministicEvaluatorAdapter } from "./deterministic";
import { ModelJudgeEvaluatorAdapter } from "./modelJudge";
import { HumanEvaluatorAdapter } from "./humanReview";
import { MoodyBluesProxyOracleAdapter } from "./moodyBluesProxyOracle";

export * from "./contracts";
export * from "./deterministic";
export * from "./modelJudge";
export * from "./humanReview";
export * from "./moodyBluesProxyOracle";

const defaultDeterministic = new DeterministicEvaluatorAdapter();
const defaultModelJudge = new ModelJudgeEvaluatorAdapter();
const defaultHuman = new HumanEvaluatorAdapter();
const moodyBluesProxyOracle = new MoodyBluesProxyOracleAdapter();

const adapterRegistry = new Map<string, EvaluatorAdapter>([
  [defaultDeterministic.evaluator_id, defaultDeterministic],
  [defaultModelJudge.evaluator_id, defaultModelJudge],
  [defaultHuman.evaluator_id, defaultHuman],
  [moodyBluesProxyOracle.evaluator_id, moodyBluesProxyOracle],
]);

export function getEvaluatorAdapterForGraderType(
  type: GraderType
): EvaluatorAdapter {
  switch (type) {
    case "deterministic":
      return defaultDeterministic;
    case "model_based":
      return defaultModelJudge;
    case "human":
      return defaultHuman;
    default:
      return defaultDeterministic;
  }
}

/**
 * The adapter a definition names in `grader_config.evaluator_id`, else the default for its grader
 * type. An unknown name is an error: another grader would answer a question nobody asked.
 */
export function resolveEvaluatorAdapter(definition: EvalDefinition): EvaluatorAdapter {
  const named = definition.grader_config?.["evaluator_id"];
  if (named === undefined) return getEvaluatorAdapterForGraderType(definition.grader_type);
  const adapter = adapterRegistry.get(String(named));
  if (!adapter) throw new Error(`No evaluator adapter is registered as "${String(named)}".`);
  return adapter;
}

export function registerEvaluatorAdapter(adapter: EvaluatorAdapter): void {
  adapterRegistry.set(adapter.evaluator_id, adapter);
}

export function getEvaluatorAdapter(evaluatorId: string): EvaluatorAdapter | undefined {
  return adapterRegistry.get(evaluatorId);
}
