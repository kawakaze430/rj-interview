import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const LONGITUDINAL_CALIBRATION_FEATURE_ID = "R04-F78" as const;
export const LONGITUDINAL_CALIBRATION_EVENT_TYPE =
  "com.vitatalent.r04.longitudinal_talent_graph_outcome_calibration.v1" as const;
export const LONGITUDINAL_CALIBRATION_EVENT_SOURCE =
  "/api/v2/rj_interview/longitudinal-talent-graph-outcome-calibration" as const;
export const LONGITUDINAL_CALIBRATION_TABLE_NAME =
  "rj_interview_longitudinal_talent_graph_f78" as const;
export const QUESTION_FATIGUE_EXPOSURE_THRESHOLD = 30;
export const DRIFT_ALERT_MIN_SAMPLE_SIZE = 50;
export const DRIFT_ALERT_STD_DEV_THRESHOLD = 0.35;

export const AnonymizedRubricVectorSchema = z.object({
  anonymizedVectorId: z.string().trim().min(1).max(256),
  meanRubricScore: z.number().min(0).max(100),
  funnelPassRatePct: z.number().min(0).max(100),
  questionExposureCount: z.number().int().min(0).max(10000),
});

export const CreateLongitudinalCalibrationSchema = z.object({
  cohortName: z.string().trim().min(2).max(160),
  department: z.string().trim().min(1).max(128),
  geography: z.string().trim().min(2).max(64),
  baselineMeanScore: z.number().min(0).max(100),
  baselineStdDev: z.number().gt(0).max(50),
  anonymizedRubricVectors: z.array(AnonymizedRubricVectorSchema).min(1).max(500),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateLongitudinalCalibrationSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteLongitudinalCalibrationSchema = z.object({
  id: z.string().uuid(),
});

export type AnonymizedRubricVector = z.infer<typeof AnonymizedRubricVectorSchema>;
export type CreateLongitudinalCalibrationInput = z.input<
  typeof CreateLongitudinalCalibrationSchema
>;
export type CreateLongitudinalCalibrationParsed = z.output<
  typeof CreateLongitudinalCalibrationSchema
>;

export type CalibrationMode =
  | "FULL_LONGITUDINAL_CALIBRATION_LOOP"
  | "SNAPSHOT_DRIFT_FALLBACK";

export interface LongitudinalCalibrationPayload {
  cohortName: string;
  department: string;
  geography: string;
  calibrationMode: CalibrationMode;
  baselineMeanScore: number;
  baselineStdDev: number;
  sampleSize: number;
  currentMeanScore: number;
  currentStdDev: number;
  driftStandardDeviations: number;
  driftAlertTriggered: boolean;
  avgFunnelPassRatePct: number;
  questionFatigueRatePct: number;
  piiExposureCount: 0;
  sanitizedPiiIdsCount: number;
  anonymizedVectors: AnonymizedRubricVector[];
  calibrationDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type LongitudinalCalibrationRow = CoreStateRow<LongitudinalCalibrationPayload>;
