import { redirect } from "next/navigation";

/** The older address of evaluation campaigns (ADR 0012). Links keep their query. */
export default async function ExperimentLabPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = new URLSearchParams(Object.entries(await searchParams).flatMap(([name, value]) => [value ?? []].flat().map((v) => [name, v])));
  redirect(`/dashboard/campaigns${query.size > 0 ? `?${query}` : ""}`);
}
