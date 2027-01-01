import { check, requireAccess, requireAdmin, type Actor } from "../../core/review/access";
import type { Setup, Edit, Calibration } from "./interviewer_training_shadow_calibration_mode_schema";

export function kappa(gold: number[], ratings: number[]) {
  check(gold.length === ratings.length, "Rate every criterion.");
  const n = gold.length;
  const agreements = ratings.filter((r,i) => r === gold[i]).length;
  const chance = [1,2,3,4].reduce((s,r) =>
    s + ratings.filter(x => x === r).length * gold.filter(x => x === r).length, 0);
  check(chance < n*n, "Insufficient variation.");
  return (n * agreements - chance) / (n*n - chance);
}
export function assign(input: Setup, a: Actor): Calibration {
  requireAdmin(a);
  requireAccess(input.trainee !== a.actorId);
  return { ...input, grader: a.actorId, attempts: [], streak: 0, expires: null };
}
export function revise(v: Calibration, input: Edit, a: Actor, now = Date.now()): Calibration {
  if (input.action !== "score") {
    requireAdmin(a);
    requireAccess(a.actorId === v.grader);
    if (input.action === "revoke") return { ...v, expires: null, streak: 0 };
    check(v.mocks.length < 100 && !v.mocks.some(m => m.id === input.mock.id || m.recording === input.mock.recording),
      "Choose a distinct mock and recording.");
    return { ...v, mocks: [...v.mocks, input.mock], expires: null, streak: 0 };
  }
  requireAccess(a.actorId === v.trainee);
  const current = v.mocks[v.attempts.length];
  check(current && input.mockId === current.id, "This mock is not next in the assignment.");
  const agreement = kappa(current.gold, input.ratings);
  const passed = agreement >= 0.8;
  const streak = passed ? (v.expires !== null && v.expires <= now ? 1 : v.streak + 1) : 0;
  const attempt = { id: current.id, ratings: input.ratings, kappa: agreement, passed, at: now };
  return { ...v, attempts: [...v.attempts, attempt], streak, expires: streak >= 3 ? now + 30*86400000 : null };
}
export function report(v: Calibration, a: Actor, now = Date.now()) {
  requireAccess(a.actorId === v.trainee || a.actorId === v.grader);
  const next = v.mocks[v.attempts.length];
  return { track: v.track, streak: v.streak, eligible: !!v.expires && v.expires > now, expires: v.expires,
    next: next ? { id: next.id, recording: next.recording, criteria: next.gold.length } : null,
    results: v.attempts.map((attempt,i) => ({ ...attempt, gold: v.mocks[i].gold })) };
}
