import { notFound } from "next/navigation";
import { MockCoachPanel } from "@/components/interview-studio/mock-coach-panel";

export default function MockCoachFunctionalPage() {
  if (process.env.NODE_ENV === "production" || process.env.ENABLE_FUNCTIONAL_TEST_PAGES !== "1") {
    notFound();
  }

  return <main><MockCoachPanel /></main>;
}
