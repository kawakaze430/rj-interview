import { computeSha256Hex } from "../../core/shared/production_kernel";
import type { Workflow } from "../../core/review/workflow";
import { create, patch, type Setup, type Answer, type Session } from "./computerized_adaptive_testing_irt_engine_schema";
import { initialize, respond, progress, snapshot } from "./computerized_adaptive_testing_irt_engine_adapter";

export const workflow: Workflow<Setup,Answer,Session> = {
  table: "rj_interview_irt_adaptive_tests_f67", create, patch, start: initialize, change: respond, project: snapshot,
  describe: (v, owner) => ({ label: v.candidateSessionId, key: computeSha256Hex(v.candidateSessionId),
    readers: [owner, v.participant], status: progress(v).reason ? "COMPLETED" : "RUNNING" }),
};
