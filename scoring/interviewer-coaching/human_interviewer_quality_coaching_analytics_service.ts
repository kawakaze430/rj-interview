import { check, requireAccess, type Actor } from "../../core/review/access";
import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { buildInterviewerCoachingPayload } from "./human_interviewer_quality_coaching_analytics_adapter";
import { CreateInterviewerCoachingSchema, INTERVIEWER_COACHING_TABLE_NAME, update,
  type Edit, type Setup, type InterviewerCoachingPayload } from "./human_interviewer_quality_coaching_analytics_schema";

type PrivateRecord = { owner: string; sessionKey: string; digest: InterviewerCoachingPayload | null };
export function analyze(input: Setup, a: Actor): PrivateRecord {
  check(new Set(input.turns.map(t => t.turnId)).size === input.turns.length, "Duplicate transcript turn.");
  check(input.turns.some(t => t.speaker === "INTERVIEWER" && t.durationSec > 0), "Interviewer evidence required.");
  const digest = buildInterviewerCoachingPayload({ ...input, interviewerId: a.actorId }, a.tenantId, false);
  return { owner: a.actorId, sessionKey: computeSha256Hex([a.actorId,input.interviewSessionId]), digest };
}
export function view(v: PrivateRecord, a: Actor) {
  requireAccess(a.actorId === v.owner);
  return v.digest ?? { withdrawn: true };
}
export function revise(v: PrivateRecord, edit: Edit, a: Actor): PrivateRecord {
  requireAccess(a.actorId === v.owner);
  check(v.digest, "This digest has been withdrawn.");
  return { ...v, digest: edit.action === "withdraw" ? null :
    { ...v.digest, privateDigestOnly: true, reviewerNotes: edit.reviewerNotes } };
}
export const workflow: Workflow<Setup, Edit, PrivateRecord> = {
  table: INTERVIEWER_COACHING_TABLE_NAME, create: CreateInterviewerCoachingSchema, patch: update, start: analyze,
  change: revise, project: view,
  describe: v => ({ key: v.sessionKey, readers: [v.owner], label: v.digest?.interviewSessionId ?? "Withdrawn",
    status: "COMPLETED" }),
};
