import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";

const item = z.strictObject({
  itemId: label, prompt: z.string().trim().min(1).max(2000),
  options: z.array(z.string().trim().min(1).max(500)).min(2).max(8),
  answer: z.number().int().min(1).max(8),
  difficultyB: z.number().min(-4).max(4),
  discriminationA: z.number().min(0.2).max(4),
  guessingC: z.number().min(0).max(0.35),
}).refine(i => i.answer <= i.options.length && new Set(i.options).size === i.options.length);
export const create = z.strictObject({
  candidateSessionId: label, participant: uid, bankRevision: label,
  fixedFormItemCount: z.number().int().positive().max(100),
  bank: z.array(item).min(1).max(100),
}).refine(v => new Set(v.bank.map(i => i.itemId)).size === v.bank.length &&
  new Set(v.bank.map(i => i.prompt)).size === v.bank.length);
export const patch = z.strictObject({ ...revision, itemId: label, choice: z.number().int().min(1).max(8) });
export type Setup = z.output<typeof create>;
export type Answer = z.output<typeof patch>;
export type Item = z.output<typeof item>;
export type IrtItemResponse = Pick<Item,"itemId" | "difficultyB" | "discriminationA" | "guessingC"> & { correct: boolean };
export interface Session extends Setup {
  bankDigest: string;
  responses: IrtItemResponse[];
}
