import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const SHADOW_CALIBRATION_FEATURE_ID = "R04-F65" as const;
export const SHADOW_CALIBRATION_EVENT_TYPE =
  "com.vitatalent.r04.interviewer_training_shadow_calibration_mode.v1" as const;
export const SHADOW_CALIBRATION_EVENT_SOURCE =
  "/api/v2/rj_interview/interviewer-training-shadow-calibration-mode" as const;
export const SHADOW_CALIBRATION_TABLE_NAME = "rj_interview_shadow_calibration_f65" as const;
export const CERTIFICATION_KAPPA_THRESHOLD = 0.8;
export const CERTIFICATION_MIN_MOCKS = 3;

export const CalibrationMockSchema = z.object({
  mockSessionId: z.string().trim().min(1).max(120),
  traineeScorePct: z.number().min(0).max(100),
  goldBarRaiserScorePct: z.number().min(0).max(100),
  traineeDecision: z.enum(["STRONG_HIRE", "HIRE", "LEAN_NO_HIRE", "NO_HIRE"]),
  goldDecision: z.enum(["STRONG_HIRE", "HIRE", "LEAN_NO_HIRE", "NO_HIRE"]),
});

export const CreateShadowCalibrationSchema = z.object({
  traineeInterviewerId: z.string().trim().min(1).max(128),
  roleTrack: z.string().trim().min(1).max(120).default("ENGINEERING"),
  mockEvaluations: z.array(CalibrationMockSchema).min(1).max(20),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateShadowCalibrationSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteShadowCalibrationSchema = z.object({
  id: z.string().uuid(),
});

export type CalibrationMock = z.infer<typeof CalibrationMockSchema>;
export type CreateShadowCalibrationInput = z.input<typeof CreateShadowCalibrationSchema>;
export type CreateShadowCalibrationParsed = z.output<typeof CreateShadowCalibrationSchema>;

export interface ShadowCalibrationPayload {
  traineeInterviewerId: string;
  roleTrack: string;
  calibrationMode: "R18_CERTIFICATION_GATE" | "SCORE_DELTA_ONLY_FALLBACK";
  mocksCompletedCount: number;
  meanAbsScoreDeltaPct: number;
  decisionAgreementRate: number;
  estimatedKappa: number;
  r18PanelCertified: boolean;
  certificationStatus: "CERTIFIED_R18_ELIGIBLE" | "IN_TRAINING_NOT_ELIGIBLE";
  calibrationDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type ShadowCalibrationRow = CoreStateRow<ShadowCalibrationPayload>;
