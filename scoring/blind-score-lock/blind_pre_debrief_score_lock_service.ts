import { computeSha256Hex } from "../../core/shared/production_kernel";
import type { Workflow } from "../../core/review/workflow";
import { openLoop, submit, complete, applyBlindReadGate } from "./blind_pre_debrief_score_lock_adapter";
import { create, patch, type LockedLoop, type Setup, type Submit } from "./blind_pre_debrief_score_lock_schema";

export const workflow: Workflow<Setup, Submit, LockedLoop> = {
  table: "rj_interview_blind_score_lock_f71", create, patch, start: openLoop, change: submit,
  describe: (v, owner) => ({
    key: computeSha256Hex([v.candidateSessionId, v.loopId]), label: v.loopId, readers: [owner, ...v.interviewers],
    status: complete(v) ? "COMPLETED" : "PENDING",
  }),
  units: input => input.interviewers.length,
  project: (v, a, row) => applyBlindReadGate(v, a.actorId, row.actor_id),
};
