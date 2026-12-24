import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const PREDICTIVE_VALIDITY_FEATURE_ID = "R04-F57" as const;
export const PREDICTIVE_VALIDITY_EVENT_TYPE =
  "com.vitatalent.r04.post_hire_90_180_day_predictive_validity_tracker.v1" as const;
export const PREDICTIVE_VALIDITY_EVENT_SOURCE =
  "/api/v2/rj_interview/post-hire-90-180-day-predictive-validity-tracker" as const;
export const PREDICTIVE_VALIDITY_TABLE_NAME = "rj_interview_predictive_validity_f57" as const;
export const SIGNIFICANCE_ALPHA = 0.05;
export const PRUNE_R_THRESHOLD = 0.15;

export const CohortSampleSchema = z.object({
  anonymizedHireId: z.string().trim().min(1).max(128),
  interviewScore: z.number().min(0).max(100),
  hrisPerformanceRating: z.number().min(1).max(5),
});

export const CreatePredictiveValiditySchema = z.object({
  rubricDimensionKey: z.string().trim().min(1).max(120),
  horizonDays: z.union([z.literal(90), z.literal(180)]),
  cohortSamples: z.array(CohortSampleSchema).min(4).max(1000),
  simulateDegraded: z.boolean().optional(),
});

export const UpdatePredictiveValiditySchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeletePredictiveValiditySchema = z.object({
  id: z.string().uuid(),
});

export type CohortSample = z.infer<typeof CohortSampleSchema>;
export type CreatePredictiveValidityInput = z.input<typeof CreatePredictiveValiditySchema>;
export type CreatePredictiveValidityParsed = z.output<typeof CreatePredictiveValiditySchema>;

export interface PredictiveValidityPayload {
  rubricDimensionKey: string;
  horizonDays: 90 | 180;
  trackerMode: "PEARSON_SIGNIFICANCE_ENGINE" | "DESCRIPTIVE_ONLY_FALLBACK";
  sampleSize: number;
  meanInterviewScore: number;
  meanHrisRating: number;
  pearsonR: number;
  spearmanRho?: number;
  tStatistic: number;
  pValue: number;
  statisticallySignificant: boolean;
  recommendPrune: boolean;
  validityDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PredictiveValidityRow = CoreStateRow<PredictiveValidityPayload>;
