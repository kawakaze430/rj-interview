import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const SILVER_MEDALIST_FEATURE_ID = "R04-F60" as const;
export const SILVER_MEDALIST_EVENT_TYPE =
  "com.vitatalent.r04.automated_candidate_feedback_silver_medalist_pool.v1" as const;
export const SILVER_MEDALIST_EVENT_SOURCE =
  "/api/v2/rj_interview/automated-candidate-feedback-silver-medalist-pool" as const;
export const SILVER_MEDALIST_TABLE_NAME = "rj_interview_silver_medalist_pools_f60" as const;
export const SILVER_MEDALIST_SCORE_THRESHOLD = 75;

export const CreateSilverMedalistSchema = z.object({
  candidateId: z.string().trim().min(1).max(128),
  roleFamily: z.string().trim().min(1).max(120),
  finalScorePct: z.number().min(0).max(100),
  strengths: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
  growthAreas: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  proposedFeedbackDraft: z.string().trim().min(1).max(4000),
  legalTemplateId: z.string().trim().min(1).max(120),
  targetCrmPoolKey: z.string().trim().min(1).max(120).default("silver-medalist-general"),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateSilverMedalistSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  targetCrmPoolKey: z.string().trim().min(1).max(120).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteSilverMedalistSchema = z.object({
  id: z.string().uuid(),
});

export type CreateSilverMedalistInput = z.input<typeof CreateSilverMedalistSchema>;
export type CreateSilverMedalistParsed = z.output<typeof CreateSilverMedalistSchema>;

export interface SilverMedalistPayload {
  candidateId: string;
  roleFamily: string;
  deliveryMode: "POLICY_CONSTRAINED_FEEDBACK_AND_CRM" | "TEMPLATE_ONLY_FALLBACK";
  finalScorePct: number;
  silverMedalistQualified: boolean;
  crmPoolTagged: boolean;
  targetCrmPoolKey: string;
  legalTemplateId: string;
  legalCompliancePassed: boolean;
  blockedLiabilityTerms: string[];
  vettedFeedbackSummary: string;
  feedbackDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type SilverMedalistRow = CoreStateRow<SilverMedalistPayload>;
