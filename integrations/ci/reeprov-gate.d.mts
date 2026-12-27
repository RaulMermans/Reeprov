export interface GateOptions {
  json?: boolean;
  case_runs: Array<{ case_id: string; run_id: string }>;
  url?: string; baseline?: string; run?: string; cases?: string; policy?: string; suite?: string;
  dataset?: string; ref?: string; output?: string; timeout?: string;
}
export interface GateRequestBody {
  baseline_id: string;
  candidate_run_id?: string;
  case_runs?: Array<{ case_id: string; run_id: string }>;
  policy_id?: string; policy_version?: number;
  suite_id?: string; suite_version?: number;
  dataset_id?: string; dataset_version?: number;
  candidate_ref?: string;
}
export const EXIT: Record<string, 0 | 1 | 2>;
export const NO_DECISION: 3;
export function parseOptions(argv: string[]): GateOptions;
export function requestBody(options: GateOptions): Promise<GateRequestBody>;
export function requestDecision(input: { url: string; key?: string; body: unknown; timeoutMs?: number; attempts?: number; waitMs?: number }):
  Promise<{ decision?: Record<string, unknown>; error?: { code: string; message: string; http_status?: number } }>;
export function main(argv: string[], env?: Record<string, string | undefined>, print?: Pick<Console, "log" | "error">): Promise<number>;
