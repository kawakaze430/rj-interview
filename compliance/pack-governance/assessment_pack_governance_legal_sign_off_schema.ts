import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";

const prompt = z.string().min(1).max(10000).refine(text => !!text.trim());
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const roles = ["HR", "LEGAL", "BAR_RAISER"] as const;
export const create = z.strictObject({ packKey: label, prompt, HR: uid, LEGAL: uid, BAR_RAISER: uid })
  .refine(v => new Set(roles.map(role => v[role])).size === roles.length);
export const patch = z.discriminatedUnion("action", [
  z.strictObject({ ...revision, action: z.literal("bind"), interviewId: uid }),
  z.strictObject({ ...revision, action: z.literal("approve"), digest }),
  z.strictObject({ ...revision, action: z.literal("publish") }),
  z.strictObject({ ...revision, action: z.literal("execute"), digest, run: uid }),
  z.strictObject({ ...revision, action: z.literal("revoke") }),
  z.strictObject({ ...revision, action: z.literal("revise"), prompt }),
]);
export type Setup = z.output<typeof create>;
export type Change = z.output<typeof patch>;
export interface Pack extends Setup {
  interviewId?: string;
  author: string;
  digest: string;
  published: boolean;
  approvals: Partial<Record<typeof roles[number], string>>;
  history: { by: string; at: string; action: Change["action"] | "create"; digest: string; prompt?: string; run?: string }[];
}
