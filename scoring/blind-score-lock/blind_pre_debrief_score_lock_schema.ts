import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";

export const create = z.strictObject({
  candidateSessionId: label, loopId: label,
  interviewers: z.array(uid).min(2).max(15).refine(ids => new Set(ids).size === ids.length),
  aiCompositeScore: z.number().min(0).max(100).nullable().default(null),
});
export const patch = z.strictObject({
  ...revision, rating: z.number().int().min(1).max(5),
  evidenceQuotes: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
});
export type Setup = z.output<typeof create>;
export type Submit = z.output<typeof patch>;
export type LockedLoop = Setup & {
  submissions: Record<string, { submittedAt: string; rating: number; evidenceQuotes: string[] }>;
};
