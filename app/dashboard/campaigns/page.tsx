import { EvaluationCampaignsView } from "@/components/proof-layer/EvaluationCampaignsView";

export const metadata = {
  title: "Evaluation Campaigns | Reeprov",
  description: "Arms, variables and repetitions over a recorded run, graded with one suite.",
};

export default function EvaluationCampaignsPage() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <EvaluationCampaignsView />
    </div>
  );
}
