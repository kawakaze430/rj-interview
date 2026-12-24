import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CAREER_LADDER_MAPPER_TABLE_NAME,
  LEVEL_BAR_THRESHOLDS,
  LEVEL_ORDER,
  type CareerLadderMapPayload,
  type CareerLevel,
  type CompetencyEvaluation,
  type CompetencyLevelBarGap,
  type CreateCareerLadderMapParsed,
} from "./enterprise_career_ladder_leveling_mapper_l3_l8_schema";

export function createCareerLadderMapperSupabaseRepository(): CoreStateRepository<CareerLadderMapPayload> {
  return createSupabaseStateRepository<CareerLadderMapPayload>(CAREER_LADDER_MAPPER_TABLE_NAME);
}

export function mapScoreToCareerLevel(scorePct: number): CareerLevel {
  if (scorePct >= 93) return "L8";
  if (scorePct >= 85) return "L7";
  if (scorePct >= 77) return "L6";
  if (scorePct >= 67) return "L5";
  if (scorePct >= 55) return "L4";
  return "L3";
}

export function computeWeightedCompositeScore(competencies: CompetencyEvaluation[]): number {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const item of competencies) {
    weightedSum += item.scorePct * item.weight;
    totalWeight += item.weight;
  }
  if (totalWeight <= 0) return 0;
  return Number((weightedSum / totalWeight).toFixed(2));
}

export function computeLevelBarGapByCompetency(
  competencies: CompetencyEvaluation[],
  targetLevel: CareerLevel,
): CompetencyLevelBarGap[] {
  const targetBarPct = LEVEL_BAR_THRESHOLDS[targetLevel];
  return competencies.map((item) => {
    const gapPct = Number((item.scorePct - targetBarPct).toFixed(2));
    return {
      competencyKey: item.competencyKey,
      scorePct: item.scorePct,
      weight: item.weight,
      targetBarPct,
      gapPct,
      meetsTargetBar: item.scorePct >= targetBarPct,
    };
  });
}

export function buildCareerLadderMapPayload(
  input: CreateCareerLadderMapParsed,
  tenantId: string,
  degradedMode: boolean,
): CareerLadderMapPayload {
  const compositeScorePct = computeWeightedCompositeScore(input.competencies);
  const recommendedLevel = mapScoreToCareerLevel(compositeScorePct);
  const levelDeltaFromTarget = LEVEL_ORDER[recommendedLevel] - LEVEL_ORDER[input.targetLevel];
  const downLevelRisk = levelDeltaFromTarget < 0;
  const levelBarGapByCompetency = computeLevelBarGapByCompetency(
    input.competencies,
    input.targetLevel,
  );

  const matrixDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    track: input.track,
    targetLevel: input.targetLevel,
    recommendedLevel,
    compositeScorePct,
    levelBarGapByCompetency,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    track: input.track,
    targetLevel: input.targetLevel,
    recommendedLevel,
    mapperMode: degradedMode ? "RULE_TABLE_FALLBACK" : "WEIGHTED_COMPETENCY_MATRIX",
    compositeScorePct,
    levelDeltaFromTarget,
    downLevelRisk,
    competenciesEvaluatedCount: input.competencies.length,
    levelBarGapByCompetency,
    matrixDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
