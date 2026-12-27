/** What a caller of the evaluation and gate endpoints may use. */

import type { z } from "zod";
import { invalidRequest } from "@/lib/api/errors";
import type { EvaluationRun } from "@/lib/core/contracts/evalDefinitions";
import { mayAccess, type AuthorizeResult } from "./accessControl";

/** A suite or dataset of one project is for that project. One without a project is shared by the instance. */
export const mayUseAsset = (auth: AuthorizeResult, asset: { project_id?: string }): boolean =>
  asset.project_id === undefined || mayAccess(auth, asset.project_id);

/** The body as the schema reads it, or a 400 that names every problem. */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return parsed.data;
}

export function positiveVersion(value: string | null): number | undefined {
  if (value === null || value === "") return undefined;
  if (!/^[1-9]\d{0,8}$/.test(value)) throw invalidRequest("version must be a positive whole number.");
  return Number(value);
}

/** Findings and reasons can quote recorded content. A gate credential needs them to explain a refusal. */
export const seesFindings = (auth: AuthorizeResult): boolean =>
  !auth.credential || auth.credential.scopes.some((s) => s === "content:read" || s === "evaluations:write");

/** An evaluation as this caller may see it. A credential never gets the copy of the whole run. */
export function evaluationView(auth: AuthorizeResult, evaluation: EvaluationRun) {
  if (!auth.credential) return evaluation;
  const { evaluated_artifact: _artifact, ...rest } = evaluation;
  if (seesFindings(auth)) return rest;
  const { errors: _errors, results, summary, ...facts } = rest;
  const { verdict_reason: _reason, ...counts } = summary;
  return {
    ...facts,
    summary: counts,
    results: results.map((r) => ({
      eval_id: r.eval_id, eval_definition_id: r.eval_definition_id, eval_case_id: r.eval_case_id, name: r.name,
      passed: r.passed, severity: r.severity, score: r.score, grader_status: r.grader_status,
    })),
  };
}
