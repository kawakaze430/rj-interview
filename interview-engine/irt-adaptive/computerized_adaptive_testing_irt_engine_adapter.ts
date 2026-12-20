import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  IRT_ADAPTIVE_TABLE_NAME,
  IRT_PRECISION_TARGET_SE,
  type CreateIrtAdaptiveTestParsed,
  type IrtAdaptiveTestPayload,
  type IrtItemResponse,
} from "./computerized_adaptive_testing_irt_engine_schema";

const THETA_MIN = -3.5;
const THETA_MAX = 3.5;
const QUADRATURE_POINTS = 29;
const PROBABILITY_EPSILON = 1e-12;

export function createIrtAdaptiveTestSupabaseRepository(): CoreStateRepository<IrtAdaptiveTestPayload> {
  return createSupabaseStateRepository<IrtAdaptiveTestPayload>(IRT_ADAPTIVE_TABLE_NAME);
}

function buildNormalPriorGrid(): Array<{ theta: number; logPrior: number }> {
  const step = (THETA_MAX - THETA_MIN) / (QUADRATURE_POINTS - 1);
  const points: Array<{ theta: number; logPrior: number }> = [];
  for (let i = 0; i < QUADRATURE_POINTS; i += 1) {
    const theta = THETA_MIN + i * step;
    // Standard normal prior N(0, 1); normalizing constant cancels after softmax.
    const logPrior = -0.5 * theta * theta;
    points.push({ theta, logPrior });
  }
  return points;
}

function probability3PL(theta: number, item: IrtItemResponse): number {
  const z = -item.discriminationA * (theta - item.difficultyB);
  const logistic = 1 / (1 + Math.exp(z));
  const raw = item.guessingC + (1 - item.guessingC) * logistic;
  return Math.min(1 - PROBABILITY_EPSILON, Math.max(PROBABILITY_EPSILON, raw));
}

export function estimateEapTheta3PL(responses: readonly IrtItemResponse[]): {
  theta: number;
  standardErrorTheta: number;
} {
  const grid = buildNormalPriorGrid();
  const logPosteriors: number[] = [];
  let maxLogPosterior = Number.NEGATIVE_INFINITY;

  for (const point of grid) {
    let logPost = point.logPrior;
    for (const item of responses) {
      const p = probability3PL(point.theta, item);
      logPost += item.correct ? Math.log(p) : Math.log(1 - p);
    }
    logPosteriors.push(logPost);
    if (logPost > maxLogPosterior) {
      maxLogPosterior = logPost;
    }
  }

  let weightSum = 0;
  const unnormalizedWeights: number[] = [];
  for (const logPost of logPosteriors) {
    const weight = Math.exp(logPost - maxLogPosterior);
    unnormalizedWeights.push(weight);
    weightSum += weight;
  }

  let meanTheta = 0;
  for (let i = 0; i < grid.length; i += 1) {
    meanTheta += (unnormalizedWeights[i] / weightSum) * grid[i].theta;
  }

  let varianceTheta = 0;
  for (let i = 0; i < grid.length; i += 1) {
    const diff = grid[i].theta - meanTheta;
    varianceTheta += (unnormalizedWeights[i] / weightSum) * diff * diff;
  }

  return {
    theta: Number(meanTheta.toFixed(4)),
    standardErrorTheta: Number(Math.sqrt(Math.max(0, varianceTheta)).toFixed(4)),
  };
}

export function buildIrtAdaptiveTestPayload(
  input: CreateIrtAdaptiveTestParsed,
  tenantId: string,
  degradedMode: boolean,
): IrtAdaptiveTestPayload {
  const administeredItemCount = input.responses.length;
  const { theta, standardErrorTheta } = estimateEapTheta3PL(input.responses);
  const precisionTargetMet = standardErrorTheta < IRT_PRECISION_TARGET_SE;
  const itemSavingsPct = Number(
    (((input.fixedFormItemCount - administeredItemCount) / input.fixedFormItemCount) * 100).toFixed(
      2,
    ),
  );
  const nextRecommendedDifficultyB = Number(theta.toFixed(2));

  const irtDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    administeredItemCount,
    theta,
    standardErrorTheta,
    precisionTargetMet,
    degradedMode,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    engineMode: degradedMode ? "FIXED_FORM_FALLBACK" : "IRT_3PL_EAP_ADAPTIVE",
    fixedFormItemCount: input.fixedFormItemCount,
    administeredItemCount,
    theta,
    standardErrorTheta,
    precisionTargetMet,
    itemSavingsPct,
    nextRecommendedDifficultyB,
    irtDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
