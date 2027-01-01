import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";

export const levels = ["L3", "L4", "L5", "L6", "L7", "L8"] as const;
const version = z.number().int().positive();
const scale = z.strictObject({ skill: label, max: z.number().positive().max(10000),
  rubricTags: z.array(label).min(1).max(20).optional(),
  bars: z.array(z.number().nonnegative()).length(6),
}).refine(s => s.bars.every((bar,i) => bar <= s.max && (i === 0 || bar > s.bars[i-1])));
const score = z.strictObject({ skill: label, score: z.number().nonnegative(), source: label, revision: version });
export const create = z.strictObject({
  r38: z.strictObject({ signature: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  session: label, track: label, target: z.enum(levels), reviewer: uid, revision: version,
  skills: z.array(scale).min(1).max(30), evidence: z.array(score).min(1).max(100),
}).refine(v => new Set(v.skills.map(s => s.skill)).size === v.skills.length && v.evidence.every(e => {
  const matches = v.skills.filter(s => e.skill === s.skill || s.rubricTags?.includes(e.skill));
  return matches.length===1 && e.score<=matches[0].max && e.revision===v.revision;
}));
export const patch = z.strictObject({ ...revision, digest: z.string().regex(/^[0-9a-f]{64}$/),
  level: z.enum(levels), rationale: z.string().trim().min(1).max(1000) });
export type Setup = z.output<typeof create>;
export type Edit = z.output<typeof patch>;
export type Mapping = Setup & { digest: string; decision: null | Pick<Edit,"level"|"rationale"> };
