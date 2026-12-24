import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const APPSEC_ASSESSMENT_FEATURE_ID = "R04-F52" as const;
export const APPSEC_ASSESSMENT_EVENT_TYPE =
  "com.vitatalent.r04.appsec_threat_modeling_live_assessment.v1" as const;
export const APPSEC_ASSESSMENT_EVENT_SOURCE =
  "/api/v2/rj_interview/appsec-threat-modeling-live-assessment" as const;
export const APPSEC_ASSESSMENT_TABLE_NAME =
  "rj_interview_appsec_assessments_f52" as const;
export const POC_EXECUTION_SLA_MS = 10000;
export const TOTAL_STRIDE_CATEGORIES = 6;

export const StrideCategorySchema = z.enum([
  "SPOOFING",
  "TAMPERING",
  "REPUDIATION",
  "INFO_DISCLOSURE",
  "DOS",
  "ELEVATION_OF_PRIVILEGE",
]);

export const VulnerabilityPatchSchema = z.object({
  vulnId: z.string().trim().min(1).max(120),
  owaspCategory: z.string().trim().min(1).max(120),
  prePatchExploitSucceeded: z.boolean(),
  postPatchExploitBlocked: z.boolean(),
  regressionTestsPassed: z.boolean(),
});

export const CreateAppSecAssessmentSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  networkIsolated: z.boolean().default(true),
  pocExecutionMs: z.number().min(0).max(60000).default(3200),
  strideCategoriesCovered: z.array(StrideCategorySchema).min(0).max(6).default([]),
  vulnerabilityPatches: z.array(VulnerabilityPatchSchema).min(1).max(20),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateAppSecAssessmentSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  pocExecutionMs: z.number().min(0).max(60000).optional(),
  strideCategoriesCovered: z.array(StrideCategorySchema).min(0).max(6).optional(),
  vulnerabilityPatches: z.array(VulnerabilityPatchSchema).min(1).max(20).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteAppSecAssessmentSchema = z.object({
  id: z.string().uuid(),
});

export type StrideCategory = z.infer<typeof StrideCategorySchema>;
export type VulnerabilityPatch = z.infer<typeof VulnerabilityPatchSchema>;
export type CreateAppSecAssessmentInput = z.input<typeof CreateAppSecAssessmentSchema>;
export type CreateAppSecAssessmentParsed = z.output<typeof CreateAppSecAssessmentSchema>;

export interface AppSecAssessmentPayload {
  candidateSessionId: string;
  assessmentMode: "LIVE_EXPLOIT_VERIFICATION" | "STATIC_SAST_FALLBACK";
  networkIsolated: boolean;
  pocExecutionMs: number;
  withinPocSla: boolean;
  strideCategoriesCovered: StrideCategory[];
  strideCoveragePct: number;
  vulnerabilityPatches: VulnerabilityPatch[];
  patchesTotal: number;
  verifiedFixesCount: number;
  appsecScorePct: number;
  patchManifestDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type AppSecAssessmentRow = CoreStateRow<AppSecAssessmentPayload>;
