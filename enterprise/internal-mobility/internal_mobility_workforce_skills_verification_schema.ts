import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const INTERNAL_MOBILITY_FEATURE_ID = "R04-F76" as const;
export const INTERNAL_MOBILITY_EVENT_TYPE =
  "com.vitatalent.r04.internal_mobility_workforce_skills_verification.v1" as const;
export const INTERNAL_MOBILITY_EVENT_SOURCE =
  "/api/v2/rj_interview/internal-mobility-workforce-skills-verification" as const;
export const INTERNAL_MOBILITY_TABLE_NAME =
  "rj_interview_internal_mobility_skills_f76" as const;

export const AssessmentDomainSchema = z.enum([
  "AI_ENGINEERING",
  "CLOUD_ARCHITECTURE",
  "PEOPLE_MANAGEMENT",
  "DATA_PLATFORM",
]);

export type AssessmentDomain = z.infer<typeof AssessmentDomainSchema>;

export const ViewerRoleSchema = z.enum(["MANAGER", "EMPLOYEE"]);

export type ViewerRole = z.infer<typeof ViewerRoleSchema>;

export const SkillAssessmentInputSchema = z.object({
  skillName: z.string().trim().min(1).max(128),
  verifiedScore: z.number().min(0).max(100),
  targetThreshold: z.number().min(0).max(100),
});

export type SkillAssessment = z.infer<typeof SkillAssessmentInputSchema>;

export const OpenInternalRoleInputSchema = z.object({
  roleId: z.string().trim().min(1).max(128),
  roleTitle: z.string().trim().min(1).max(160),
  requiredSkills: z.array(z.string().trim().min(1).max(128)).max(50),
});

export type OpenInternalRole = z.infer<typeof OpenInternalRoleInputSchema>;

export const CreateInternalMobilitySchema = z.object({
  employeeId: z.string().trim().min(1).max(128),
  department: z.string().trim().min(1).max(128),
  assessmentDomain: AssessmentDomainSchema,
  skillAssessments: z.array(SkillAssessmentInputSchema).min(1).max(30),
  openInternalRoles: z.array(OpenInternalRoleInputSchema).max(20).default([]),
  managerOptInSharing: z.boolean().default(false),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateInternalMobilitySchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  managerOptInSharing: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteInternalMobilitySchema = z.object({
  id: z.string().uuid(),
});

export type CreateInternalMobilityInput = z.input<typeof CreateInternalMobilitySchema>;
export type CreateInternalMobilityParsed = z.output<typeof CreateInternalMobilitySchema>;
export type UpdateInternalMobilityInput = z.input<typeof UpdateInternalMobilitySchema>;
export type UpdateInternalMobilityParsed = z.output<typeof UpdateInternalMobilitySchema>;

export interface InternalMobilityPayload {
  employeeId: string;
  department: string;
  assessmentDomain: AssessmentDomain;
  mobilityMode: "LIVE_SKILLS_VERIFICATION" | "OFFLINE_SKILL_SNAPSHOT_FALLBACK";
  skillAssessments: SkillAssessment[];
  openInternalRoles: OpenInternalRole[];
  certifiedSkills: string[];
  skillGaps: string[];
  overallReadinessPct: number;
  badgeIssued: boolean;
  signedSkillBadgeHex: string;
  matchedInternalRoles: OpenInternalRole[];
  managerOptInSharing: boolean;
  managerVisibilityRedacted: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type InternalMobilityRow = CoreStateRow<InternalMobilityPayload>;

export const REDACTED_BADGE_SENTINEL = "[REDACTED_NO_OPT_IN]" as const;
