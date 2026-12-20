import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const IRT_ADAPTIVE_FEATURE_ID = "R04-F67" as const;
export const IRT_ADAPTIVE_EVENT_TYPE =
  "com.vitatalent.r04.computerized_adaptive_testing_irt_engine.v1" as const;
export const IRT_ADAPTIVE_EVENT_SOURCE =
  "/api/v2/rj_interview/computerized-adaptive-testing-irt-engine" as const;
export const IRT_ADAPTIVE_TABLE_NAME = "rj_interview_irt_adaptive_tests_f67" as const;
export const IRT_PRECISION_TARGET_SE = 0.3;

export const IrtItemResponseSchema = z.object({
  itemId: z.string().trim().min(1).max(120),
  difficultyB: z.number().min(-4).max(4),
  discriminationA: z.number().min(0.2).max(4),
  guessingC: z.number().min(0).max(0.35),
  correct: z.boolean(),
});

export const CreateIrtAdaptiveTestSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  fixedFormItemCount: z.number().int().min(5).max(100).default(30),
  responses: z.array(IrtItemResponseSchema).min(1).max(60),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateIrtAdaptiveTestSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteIrtAdaptiveTestSchema = z.object({
  id: z.string().uuid(),
});

export type IrtItemResponse = z.infer<typeof IrtItemResponseSchema>;
export type CreateIrtAdaptiveTestInput = z.input<typeof CreateIrtAdaptiveTestSchema>;
export type CreateIrtAdaptiveTestParsed = z.output<typeof CreateIrtAdaptiveTestSchema>;

export interface IrtAdaptiveTestPayload {
  candidateSessionId: string;
  engineMode: "IRT_3PL_EAP_ADAPTIVE" | "FIXED_FORM_FALLBACK";
  fixedFormItemCount: number;
  administeredItemCount: number;
  theta: number;
  standardErrorTheta: number;
  precisionTargetMet: boolean;
  itemSavingsPct: number;
  nextRecommendedDifficultyB: number;
  irtDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type IrtAdaptiveTestRow = CoreStateRow<IrtAdaptiveTestPayload>;
