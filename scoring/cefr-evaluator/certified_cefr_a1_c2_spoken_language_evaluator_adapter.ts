import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CEFR_CALIBRATION_KAPPA_TARGET,
  CEFR_EVALUATOR_TABLE_NAME,
  type CefrBand,
  type CefrEvaluationPayload,
  type CefrEvaluatorMode,
  type CreateCefrEvaluationParsed,
} from "./certified_cefr_a1_c2_spoken_language_evaluator_schema";

export function createCefrEvaluatorSupabaseRepository(): CoreStateRepository<CefrEvaluationPayload> {
  return createSupabaseStateRepository<CefrEvaluationPayload>(CEFR_EVALUATOR_TABLE_NAME);
}

export function mapCompositeScoreToCefrBand(compositeScore: number): CefrBand {
  if (compositeScore >= 92) return "C2";
  if (compositeScore >= 80) return "C1";
  if (compositeScore >= 65) return "B2";
  if (compositeScore >= 50) return "B1";
  if (compositeScore >= 35) return "A2";
  return "A1";
}

export function buildCefrEvaluationPayload(
  input: CreateCefrEvaluationParsed,
  tenantId: string,
  degradedMode: boolean,
  reviewerNotes: string | null = null,
): CefrEvaluationPayload {
  const compositeScore = Number(
    (
      (input.fluencyScore +
        input.phonologyScore +
        input.lexicalRangeScore +
        input.grammarScore) /
      4
    ).toFixed(2),
  );
  const cefrBand = mapCompositeScoreToCefrBand(compositeScore);
  const meetsCalibrationTarget =
    input.humanRaterKappa === undefined ||
    input.humanRaterKappa >= CEFR_CALIBRATION_KAPPA_TARGET;
  const evaluatorMode: CefrEvaluatorMode = degradedMode
    ? "TRANSCRIPT_ONLY_FALLBACK"
    : "CERTIFIED_ACOUSTIC_AND_LEXICAL";
  const certificateIssued = !degradedMode;

  const certificateBadgeDigestSha256 = computeSha256Hex({
    tenantId,
    candidateId: input.candidateId,
    languageCode: input.languageCode,
    fluencyScore: input.fluencyScore,
    phonologyScore: input.phonologyScore,
    lexicalRangeScore: input.lexicalRangeScore,
    grammarScore: input.grammarScore,
    compositeScore,
    cefrBand,
    humanRaterKappa: input.humanRaterKappa ?? null,
    evaluatorMode,
    certificateIssued,
  });

  return {
    candidateId: input.candidateId,
    languageCode: input.languageCode,
    fluencyScore: input.fluencyScore,
    phonologyScore: input.phonologyScore,
    lexicalRangeScore: input.lexicalRangeScore,
    grammarScore: input.grammarScore,
    compositeScore,
    cefrBand,
    humanRaterKappa: input.humanRaterKappa ?? null,
    meetsCalibrationTarget,
    evaluatorMode,
    certificateIssued,
    certificateBadgeDigestSha256,
    degradedMode,
    reviewerNotes,
  };
}
