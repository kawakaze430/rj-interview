import { z } from "zod";
import { revision, uid } from "../../core/review/access";

const token = z.string().regex(/^[a-f0-9]{64}$/);
const question = z.strictObject({ questionId: uid, score: z.number().min(0).max(100) });
const questions = z.array(question).min(1).max(40)
  .refine(xs => new Set(xs.map(x => x.questionId)).size === xs.length);
const interview = z.strictObject({ token, questions: questions.optional(), score: z.number().min(0).max(100), consent: z.literal(true) });
const outcome = z.strictObject({ token, day: z.number().int().nonnegative().max(1000),
  rating: z.number().min(1).max(5).nullable(), consent: z.boolean() });
export const create = z.strictObject({
  cohort: uid, rubricVersion: uid, dimension: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
  horizonDays: z.union([z.literal(90),z.literal(180)]),
  interviews: z.array(interview).min(1).max(1000).refine(rows => new Set(rows.map(r => r.token)).size === rows.length),
});
const feed = z.strictObject({
  ...revision, action: z.literal("r03"), sentAt: z.number().int().positive(),
  signature: z.string().regex(/^[a-f0-9]{64}$/), cohort: uid, rubricVersion: uid,
  horizonDays: z.union([z.literal(90), z.literal(180)]),
  version: z.number().int().positive(),
  outcomes: z.array(outcome).min(1).max(1000).refine(xs => new Set(xs.map(x => x.token)).size === xs.length),
});
export const patch = z.discriminatedUnion("action", [
  feed,
  z.strictObject({ ...revision, action: z.literal("join"), rubricVersion: uid, version: z.number().int().positive(),
    outcomes: z.array(outcome).min(1).max(1000).refine(rows => new Set(rows.map(r => r.token)).size === rows.length) }),
  z.strictObject({ ...revision, action: z.literal("withdraw"), token }),
]);
export type CohortSample = { interviewScore: number; hrisPerformanceRating: number };
export type Setup = z.output<typeof create>;
export type Edit = z.output<typeof patch>;
export interface Study extends Omit<Setup,"interviews"> {
  version: number;
  rows: Record<string, { score: number; questions?: z.output<typeof questions>; rating: number | null; censored: boolean }>;
}
