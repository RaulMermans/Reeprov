/**
 * Evaluation campaigns over HTTP. ADR 0012 has the terms.
 *
 * A campaign is stored under the name it always had (`experiment_id`), so older
 * records and clients keep working. `/api/evaluation-campaigns` says
 * `campaign_id`; `/api/experiments` is the deprecated name of the same thing.
 */

import { NextResponse } from "next/server";
import { ApiError, invalidRequest } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/readJson";
import { experimentDefinitionSchema, type ExperimentDefinition, type ExperimentResult } from "@/lib/core/contracts/experiment";
import { getExperimentDefinition, getExperimentResult, listExperimentDefinitions, listExperimentResults, saveExperimentDefinition } from "@/lib/core/experiment/persistence";
import { ExperimentPlanner } from "@/lib/core/experiment/planner";
import { ExperimentRunner } from "@/lib/core/experiment/runner";

export type CampaignNames = "campaign" | "experiment";

/** The stored definition of a request body or file in either naming. */
export function parseCampaign(input: Record<string, unknown>): ExperimentDefinition {
  const { campaign_id, ...body } = input;
  const parsed = experimentDefinitionSchema.safeParse({
    ...body,
    ...(campaign_id === undefined ? {} : { experiment_id: campaign_id }),
    created_at: body["created_at"] || new Date().toISOString(),
  });
  if (!parsed.success) throw invalidRequest(parsed.error.issues.map((i) => `${i.path.join(".").replace("experiment_id", "campaign_id")}: ${i.message}`).join("; "));
  return parsed.data;
}

const renamed = <T extends { experiment_id: string }>({ experiment_id, ...rest }: T) => ({ campaign_id: experiment_id, ...rest });
export const campaignDefinition = (d: ExperimentDefinition) => renamed(d);
export const campaignResult = (r: ExperimentResult) => ({ ...renamed(r), trial_summaries: r.trial_summaries.map(renamed) });

function answer(names: CampaignNames, body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: names === "experiment" ? { Deprecation: "@1798329600", Link: '</api/evaluation-campaigns>; rel="successor-version"' } : {},
  });
}

export async function listCampaigns(names: CampaignNames) {
  const [definitions, results] = await Promise.all([listExperimentDefinitions(), listExperimentResults()]);
  return answer(names, names === "campaign"
    ? { campaigns: definitions.map(campaignDefinition), results: results.map(campaignResult) }
    : { experiments: definitions, results });
}

export async function storeCampaign(names: CampaignNames, request: Request) {
  const definition = parseCampaign(await readJsonObject(request));
  await saveExperimentDefinition(definition);
  return answer(names, names === "campaign" ? { campaign: campaignDefinition(definition) } : { experiment: definition }, 201);
}

export const planCampaign = async (names: CampaignNames, request: Request) =>
  answer(names, { plan: ExperimentPlanner.plan(parseCampaign(await readJsonObject(request))) });

export async function runCampaign(names: CampaignNames, request: Request) {
  const result = await ExperimentRunner.run(parseCampaign(await readJsonObject(request)));
  return answer(names, { result: names === "campaign" ? campaignResult(result) : result }, 201);
}

export async function showCampaign(names: CampaignNames, id: string) {
  const [definition, result] = await Promise.all([getExperimentDefinition(id), getExperimentResult(id)]);
  if (!definition && !result) throw new ApiError(404, "campaign_not_found", `Evaluation campaign '${id}' not found.`, true);
  return answer(names, names === "campaign"
    ? { campaign: definition && campaignDefinition(definition), result: result && campaignResult(result) }
    : { experiment: definition, result });
}
