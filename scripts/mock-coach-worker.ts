import { setTimeout as delay } from "node:timers/promises";
import { createMockCoachSupabaseRepository } from "../core/ai/ai_mock_interview_coach_adapter";
import { AiMockInterviewCoachService } from "../core/ai/ai_mock_interview_coach_service";
import { createMockCoachPoolHealth } from "../core/ai/ai_mock_interview_coach_health";
import { SupabaseMockCoachJobs } from "../core/ai/ai_mock_interview_coach_jobs";

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Coach worker requires a configured Supabase service role.");
  }
  const repository = createMockCoachSupabaseRepository();
  const jobs = new SupabaseMockCoachJobs(new AiMockInterviewCoachService({ repository, poolHealth: createMockCoachPoolHealth() }), repository);
  let stopping = false;
  process.once("SIGTERM", () => { stopping = true; });
  process.once("SIGINT", () => { stopping = true; });
  while (!stopping) {
    try {
      if (!await jobs.runNext()) await delay(250);
    } catch {
      // Errors and candidate data are not logged. Lease fencing enables retry after process loss.
      console.error("Mock coach job attempt failed; retry policy remains active.");
      await delay(1_000);
    }
  }
}
void main().catch(() => { console.error("Mock coach worker could not start."); process.exitCode = 1; });
