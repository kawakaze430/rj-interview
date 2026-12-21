import { Batch1StudioClient } from "@/components/interview-studio/batch1-studio-client";

import { MockCoachPanel } from "@/components/interview-studio/mock-coach-panel";

export const metadata = {
  title: "Core Interview Studio | RJ Interview",
  description:
    "Production CRUD console for R04-F01 through R04-F05 core interview engines.",
};

export default function InterviewStudioPage() {
  return (
    <>
      <MockCoachPanel />
      <Batch1StudioClient />
    </>
  );
}
