import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const CEFR_EVALUATOR_FEATURE_ID = "R04-F64" as const;
export const CEFR_EVALUATOR_EVENT_TYPE =
  "com.vitatalent.r04.certified_cefr_a1_c2_spoken_language_evaluator.v1" as const;
export const CEFR_EVALUATOR_EVENT_SOURCE =
  "/api/v2/rj_interview/certified-cefr-a1-c2-spoken-language-evaluator" as const;
export const CEFR_EVALUATOR_TABLE_NAME = "rj_interview_cefr_evaluations_f64" as const;
export const CEFR_CALIBRATION_KAPPA_TARGET = 0.82;

export type CefrBand = "A1" | "A2" | "B1" | "B2" | "C1" | "C2";
export type CefrEvaluatorMode = "CERTIFIED_ACOUSTIC_AND_LEXICAL" | "TRANSCRIPT_ONLY_FALLBACK";

export const CreateCefrEvaluationSchema = z.object({
  candidateId: z.string().trim().min(1).max(128),
  languageCode: z.string().trim().min(2).max(16),
  fluencyScore: z.number().min(0).max(100),
  phonologyScore: z.number().min(0).max(100),
  lexicalRangeScore: z.number().min(0).max(100),
  grammarScore: z.number().min(0).max(100),
  humanRaterKappa: z.number().min(0).max(1).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateCefrEvaluationSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  fluencyScore: z.number().min(0).max(100).optional(),
  phonologyScore: z.number().min(0).max(100).optional(),
  lexicalRangeScore: z.number().min(0).max(100).optional(),
  grammarScore: z.number().min(0).max(100).optional(),
  humanRaterKappa: z.number().min(0).max(1).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteCefrEvaluationSchema = z.object({
  id: z.string().uuid(),
});

export type CreateCefrEvaluationInput = z.input<typeof CreateCefrEvaluationSchema>;
export type CreateCefrEvaluationParsed = z.output<typeof CreateCefrEvaluationSchema>;

export interface CefrEvaluationPayload {
  candidateId: string;
  languageCode: string;
  fluencyScore: number;
  phonologyScore: number;
  lexicalRangeScore: number;
  grammarScore: number;
  compositeScore: number;
  cefrBand: CefrBand;
  humanRaterKappa: number | null;
  meetsCalibrationTarget: boolean;
  evaluatorMode: CefrEvaluatorMode;
  certificateIssued: boolean;
  certificateBadgeDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type CefrEvaluationRow = CoreStateRow<CefrEvaluationPayload>;
