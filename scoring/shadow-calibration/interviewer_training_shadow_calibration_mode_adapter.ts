import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CERTIFICATION_KAPPA_THRESHOLD,
  CERTIFICATION_MIN_MOCKS,
  SHADOW_CALIBRATION_TABLE_NAME,
  type CreateShadowCalibrationParsed,
  type ShadowCalibrationPayload,
} from "./interviewer_training_shadow_calibration_mode_schema";

export function createShadowCalibrationSupabaseRepository(): CoreStateRepository<ShadowCalibrationPayload> {
  return createSupabaseStateRepository<ShadowCalibrationPayload>(SHADOW_CALIBRATION_TABLE_NAME);
}

export function buildShadowCalibrationPayload(
  input: CreateShadowCalibrationParsed,
  tenantId: string,
  degradedMode: boolean,
): ShadowCalibrationPayload {
  const n = input.mockEvaluations.length;
  let totalAbsDelta = 0;
  let exactAgreements = 0;
  const traineeCounts = new Map<string, number>();
  const goldCounts = new Map<string, number>();
  const categories = new Set<string>();

  for (const m of input.mockEvaluations) {
    totalAbsDelta += Math.abs(m.traineeScorePct - m.goldBarRaiserScorePct);
    if (m.traineeDecision === m.goldDecision) {
      exactAgreements += 1;
    }
    traineeCounts.set(m.traineeDecision, (traineeCounts.get(m.traineeDecision) ?? 0) + 1);
    goldCounts.set(m.goldDecision, (goldCounts.get(m.goldDecision) ?? 0) + 1);
    categories.add(m.traineeDecision);
    categories.add(m.goldDecision);
  }

  const meanAbsScoreDeltaPct = Number((totalAbsDelta / n).toFixed(2));
  const observedAgreement = exactAgreements / n;
  const decisionAgreementRate = Number(observedAgreement.toFixed(4));

  let expectedChanceAgreement = 0;
  for (const category of categories) {
    const pTrainee = (traineeCounts.get(category) ?? 0) / n;
    const pGold = (goldCounts.get(category) ?? 0) / n;
    expectedChanceAgreement += pTrainee * pGold;
  }

  const rawKappa =
    expectedChanceAgreement >= 1
      ? exactAgreements === n
        ? 1
        : 0
      : (observedAgreement - expectedChanceAgreement) / (1 - expectedChanceAgreement);
  const scorePenalty = Math.max(0, meanAbsScoreDeltaPct - 10) / 100;
  const estimatedKappa = Number(
    Math.max(-1, Math.min(1, rawKappa - scorePenalty)).toFixed(4),
  );

  const r18PanelCertified =
    !degradedMode &&
    n >= CERTIFICATION_MIN_MOCKS &&
    estimatedKappa >= CERTIFICATION_KAPPA_THRESHOLD;

  const calibrationDigestSha256 = computeSha256Hex({
    tenantId,
    traineeInterviewerId: input.traineeInterviewerId,
    mocksCompletedCount: n,
    estimatedKappa,
    r18PanelCertified,
  });

  return {
    traineeInterviewerId: input.traineeInterviewerId,
    roleTrack: input.roleTrack,
    calibrationMode: degradedMode ? "SCORE_DELTA_ONLY_FALLBACK" : "R18_CERTIFICATION_GATE",
    mocksCompletedCount: n,
    meanAbsScoreDeltaPct,
    decisionAgreementRate,
    estimatedKappa,
    r18PanelCertified,
    certificationStatus: r18PanelCertified
      ? "CERTIFIED_R18_ELIGIBLE"
      : "IN_TRAINING_NOT_ELIGIBLE",
    calibrationDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
