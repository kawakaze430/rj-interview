import { z } from "zod";
import { label, revision, uid } from "../../core/review/access";

const skill = z.strictObject({ skillName: label, verifiedScore: z.number().min(0).max(100),
  targetThreshold: z.number().positive().max(100) });
export const create = z.strictObject({
  employeeId: uid, manager: uid, assessment: uid,
  skillAssessments: z.array(skill).min(1).max(30),
  openInternalRoles: z.array(z.strictObject({ roleId: label, requiredSkills: z.array(label).min(1).max(50) })).max(20).default([]),
}).refine(v => v.manager !== v.employeeId &&
  new Set(v.skillAssessments.map(s => s.skillName.toLowerCase())).size === v.skillAssessments.length);
export const patch = z.strictObject({ ...revision, action: z.enum(["accept","share","hide","revoke"]) });
export type Setup = z.output<typeof create>;
export type Edit = z.output<typeof patch>;
export type Claim = { tenant: string; employee: string; assessment: string; skills: string[]; issuedAt: string; issuer: string };
export interface Mobility extends Setup {
  issuer: string;
  badge: null | { claim: Claim; signature: string };
  shared: boolean;
  revoked: boolean;
}
