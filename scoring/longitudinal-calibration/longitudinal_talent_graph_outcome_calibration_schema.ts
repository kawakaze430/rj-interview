import { z } from "zod";
import { revision, uid } from "../../core/review/access";

const token = z.string().regex(/^[0-9a-f]{64}$/);
const score = z.number().min(0).max(100).multipleOf(0.01);
const observation = z.discriminatedUnion("consent", [
  z.strictObject({ token, score, passed: z.boolean(), exposures: z.number().int().min(0).max(10000), consent: z.literal(true) }),
  z.strictObject({ token, consent: z.literal(false) }),
]);
const observations = z.array(observation).min(1).max(1000)
  .refine(rows => new Set(rows.map(r => r.token)).size === rows.length);
export const create = z.strictObject({
  cohort: uid, department: z.string().regex(/^D[0-9]{3}$/), geography: z.enum(["APAC","EMEA","AMER"]),
  baselineRevision: uid, baselineMean: score, baselineSD: z.number().min(0.01).max(50).multipleOf(0.01), observations,
});
export const patch = z.discriminatedUnion("action", [
  z.strictObject({ ...revision, action: z.literal("backfill"), revision: z.number().int().min(2), baselineRevision: uid, observations }),
  z.strictObject({ ...revision, action: z.literal("exclude"), token }),
]);
export type Setup = z.output<typeof create>;
export type Change = z.output<typeof patch>;
export type Sample = { points: number; passed: boolean; fatigued: boolean };
export interface Cohort extends Omit<Setup,"observations"> {
  revision: number;
  members: Record<string, Sample | null>;
}
