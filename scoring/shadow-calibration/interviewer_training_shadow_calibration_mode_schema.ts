import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";

const ratings = z.array(z.number().int().min(1).max(4)).min(4).max(100);
const mock = z.strictObject({ id: label, recording: label.regex(/^[A-Za-z0-9_-]+$/), gold: ratings.refine(v => new Set(v).size > 1) });
export const create = z.strictObject({ trainee: uid, track: label, mocks: z.array(mock).min(3).max(30) })
  .refine(v => new Set(v.mocks.map(m => m.id)).size === v.mocks.length &&
    new Set(v.mocks.map(m => m.recording)).size === v.mocks.length);
export const patch = z.discriminatedUnion("action", [
  z.strictObject({ ...revision, action: z.literal("score"), mockId: label, ratings }),
  z.strictObject({ ...revision, action: z.literal("assign"), mock }),
  z.strictObject({ ...revision, action: z.literal("revoke") }),
]);
export type Setup = z.output<typeof create>;
export type Edit = z.output<typeof patch>;
export interface Calibration extends Setup {
  grader: string;
  attempts: { id: string; ratings: number[]; kappa: number; passed: boolean; at: number }[];
  streak: number;
  expires: number | null;
}
