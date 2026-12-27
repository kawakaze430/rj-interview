import { check, requireAccess, requireAdmin, type Actor } from "../../core/review/access";
import type { LockedLoop, Setup, Submit } from "./blind_pre_debrief_score_lock_schema";

export function openLoop(input: Setup, a: Actor): LockedLoop {
  requireAdmin(a);
  // The coordinator supplying the AI result cannot participate as a blinded reviewer.
  requireAccess(!input.interviewers.includes(a.actorId));
  return { ...input, submissions: {} };
}
export function complete(loop: LockedLoop) {
  return loop.interviewers.every(id => !!loop.submissions[id]);
}
export function submit(loop: LockedLoop, input: Submit, a: Actor): LockedLoop {
  requireAccess(loop.interviewers.includes(a.actorId));
  check(!loop.submissions[a.actorId], "Your score is already locked.");
  const entry = { submittedAt: new Date().toISOString(), rating: input.rating, evidenceQuotes: input.evidenceQuotes };
  return { ...loop, submissions: { ...loop.submissions, [a.actorId]: entry } };
}
export function applyBlindReadGate(loop: LockedLoop, viewer: string, owner: string) {
  requireAccess(viewer === owner || loop.interviewers.includes(viewer));
  const submitted = Object.keys(loop.submissions).length;
  const visible = viewer === owner ? complete(loop) : !!loop.submissions[viewer];
  return {
    loopId: loop.loopId, candidateSessionId: loop.candidateSessionId, submitted,
    pending: loop.interviewers.length - submitted, debriefUnlocked: complete(loop),
    peerScoresHiddenForViewer: !visible,
    ...(visible ? { aiCompositeScore: loop.aiCompositeScore, submissions: loop.submissions } : {}),
  };
}
