import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  DRIFT_ALERT_MIN_SAMPLE_SIZE,
  DRIFT_ALERT_STD_DEV_THRESHOLD,
  LONGITUDINAL_CALIBRATION_TABLE_NAME,
  QUESTION_FATIGUE_EXPOSURE_THRESHOLD,
  type AnonymizedRubricVector,
  type CreateLongitudinalCalibrationParsed,
  type LongitudinalCalibrationPayload,
} from "./longitudinal_talent_graph_outcome_calibration_schema";

const EMAIL_PII_PATTERN = /\S+@\S+\.\S+/;
const SSN_PII_PATTERN = /\d{3}-\d{2}-\d{4}/;

export function createLongitudinalCalibrationSupabaseRepository(): CoreStateRepository<LongitudinalCalibrationPayload> {
  return createSupabaseStateRepository<LongitudinalCalibrationPayload>(
    LONGITUDINAL_CALIBRATION_TABLE_NAME,
  );
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Number((Math.round(value * factor) / factor).toFixed(decimals));
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(2));
}

export interface SanitizedVectorResult {
  anonymizedVectors: AnonymizedRubricVector[];
  sanitizedPiiIdsCount: number;
}

export function sanitizeRubricVectorIds(
  vectors: AnonymizedRubricVector[],
): SanitizedVectorResult {
  let sanitizedPiiIdsCount = 0;

  const anonymizedVectors: AnonymizedRubricVector[] = vectors.map((vector) => {
    const rawId = vector.anonymizedVectorId;
    const matchesPii = EMAIL_PII_PATTERN.test(rawId) || SSN_PII_PATTERN.test(rawId);
    if (!matchesPii) {
      return vector;
    }
    sanitizedPiiIdsCount += 1;
    const digest = computeSha256Hex({ rawId });
    return {
      ...vector,
      anonymizedVectorId: `anon_${digest.slice(0, 12)}`,
    };
  });

  return { anonymizedVectors, sanitizedPiiIdsCount };
}

export interface LongitudinalCalibrationStats {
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
}

export function computeLongitudinalCalibrationStats(
  input: CreateLongitudinalCalibrationParsed,
): LongitudinalCalibrationStats {
  const { anonymizedVectors, sanitizedPiiIdsCount } = sanitizeRubricVectorIds(
    input.anonymizedRubricVectors,
  );
  const sampleSize = anonymizedVectors.length;

  let rubricScoreSum = 0;
  let funnelPassRateSum = 0;
  let fatiguedVectorsCount = 0;

  for (const vector of anonymizedVectors) {
    rubricScoreSum += vector.meanRubricScore;
    funnelPassRateSum += vector.funnelPassRatePct;
    if (vector.questionExposureCount >= QUESTION_FATIGUE_EXPOSURE_THRESHOLD) {
      fatiguedVectorsCount += 1;
    }
  }

  const rawMeanScore = sampleSize > 0 ? rubricScoreSum / sampleSize : 0;
  let varianceSum = 0;
  for (const vector of anonymizedVectors) {
    const delta = vector.meanRubricScore - rawMeanScore;
    varianceSum += delta * delta;
  }

  const currentMeanScore = roundTo(rawMeanScore, 4);
  const currentStdDev = sampleSize > 0 ? roundTo(Math.sqrt(varianceSum / sampleSize), 4) : 0;
  const driftStandardDeviations = Number(
    (Math.abs(currentMeanScore - input.baselineMeanScore) / input.baselineStdDev).toFixed(4),
  );
  const driftAlertTriggered =
    sampleSize >= DRIFT_ALERT_MIN_SAMPLE_SIZE &&
    driftStandardDeviations > DRIFT_ALERT_STD_DEV_THRESHOLD;
  const avgFunnelPassRatePct = sampleSize > 0 ? roundTo(funnelPassRateSum / sampleSize, 2) : 0;
  const questionFatigueRatePct = roundPct(fatiguedVectorsCount, sampleSize);

  return {
    sampleSize,
    currentMeanScore,
    currentStdDev,
    driftStandardDeviations,
    driftAlertTriggered,
    avgFunnelPassRatePct,
    questionFatigueRatePct,
    piiExposureCount: 0,
    sanitizedPiiIdsCount,
    anonymizedVectors,
  };
}

export function buildLongitudinalCalibrationPayload(
  input: CreateLongitudinalCalibrationParsed,
  tenantId: string,
  degradedMode: boolean,
): LongitudinalCalibrationPayload {
  const stats = computeLongitudinalCalibrationStats(input);
  const calibrationMode: LongitudinalCalibrationPayload["calibrationMode"] = degradedMode
    ? "SNAPSHOT_DRIFT_FALLBACK"
    : "FULL_LONGITUDINAL_CALIBRATION_LOOP";

  const calibrationDigestSha256 = computeSha256Hex({
    tenantId,
    cohortName: input.cohortName,
    department: input.department,
    geography: input.geography,
    calibrationMode,
    baselineMeanScore: input.baselineMeanScore,
    baselineStdDev: input.baselineStdDev,
    sampleSize: stats.sampleSize,
    currentMeanScore: stats.currentMeanScore,
    currentStdDev: stats.currentStdDev,
    driftStandardDeviations: stats.driftStandardDeviations,
    driftAlertTriggered: stats.driftAlertTriggered,
    avgFunnelPassRatePct: stats.avgFunnelPassRatePct,
    questionFatigueRatePct: stats.questionFatigueRatePct,
    piiExposureCount: stats.piiExposureCount,
    sanitizedPiiIdsCount: stats.sanitizedPiiIdsCount,
    anonymizedVectors: stats.anonymizedVectors,
  });

  return {
    cohortName: input.cohortName,
    department: input.department,
    geography: input.geography,
    calibrationMode,
    baselineMeanScore: input.baselineMeanScore,
    baselineStdDev: input.baselineStdDev,
    sampleSize: stats.sampleSize,
    currentMeanScore: stats.currentMeanScore,
    currentStdDev: stats.currentStdDev,
    driftStandardDeviations: stats.driftStandardDeviations,
    driftAlertTriggered: stats.driftAlertTriggered,
    avgFunnelPassRatePct: stats.avgFunnelPassRatePct,
    questionFatigueRatePct: stats.questionFatigueRatePct,
    piiExposureCount: 0,
    sanitizedPiiIdsCount: stats.sanitizedPiiIdsCount,
    anonymizedVectors: stats.anonymizedVectors,
    calibrationDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
