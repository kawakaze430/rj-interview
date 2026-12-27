import { z } from "zod";
import { revision, uid } from "../../core/review/access";

const token = z.string().regex(/^[a-f0-9]{64}$/);
const interview = z.strictObject({ token, score: z.number().min(0).max(100), consent: z.literal(true) });
const outcome = z.strictObject({ token, day: z.number().int().nonnegative().max(1000),
  rating: z.number().min(1).max(5).nullable(), consent: z.boolean() });
export const create = z.strictObject({
  cohort: uid, rubricVersion: uid, dimension: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
  horizonDays: z.union([z.literal(90),z.literal(180)]),
  interviews: z.array(interview).min(1).max(1000).refine(rows => new Set(rows.map(r => r.token)).size === rows.length),
});
export const patch = z.discriminatedUnion("action", [
  z.strictObject({ ...revision, action: z.literal("join"), rubricVersion: uid, version: z.number().int().positive(),
    outcomes: z.array(outcome).min(1).max(1000).refine(rows => new Set(rows.map(r => r.token)).size === rows.length) }),
  z.strictObject({ ...revision, action: z.literal("withdraw"), token }),
]);
export type CohortSample = { interviewScore: number; hrisPerformanceRating: number };
export type Setup = z.output<typeof create>;
export type Edit = z.output<typeof patch>;
export interface Study extends Omit<Setup,"interviews"> {
  version: number;
  rows: Record<string, { score: number; rating: number | null; censored: boolean }>;
}
