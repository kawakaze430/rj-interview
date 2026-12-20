import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  DATA_LEAKAGE_PENALTY_POINTS,
  HOLDOUT_GRADE_SLA_MS,
  ML_NOTEBOOK_HARNESS_TABLE_NAME,
  type CreateMlNotebookHarnessParsed,
  type HoldoutPrediction,
  type MlNotebookHarnessPayload,
} from "./data_science_ml_notebook_evaluation_harness_schema";

export function createMlNotebookHarnessSupabaseRepository(): CoreStateRepository<MlNotebookHarnessPayload> {
  return createSupabaseStateRepository<MlNotebookHarnessPayload>(ML_NOTEBOOK_HARNESS_TABLE_NAME);
}

export function computeRmse(predictions: HoldoutPrediction[]): number {
  if (predictions.length === 0) return 0;
  let squaredErrorSum = 0;
  for (const item of predictions) {
    const diff = item.yTrue - item.yPred;
    squaredErrorSum += diff * diff;
  }
  const mse = squaredErrorSum / predictions.length;
  return Number(Math.sqrt(mse).toFixed(6));
}

export function computeRocAuc(predictions: HoldoutPrediction[]): number | null {
  if (predictions.length < 2) return null;

  let positives = 0;
  let negatives = 0;
  for (const item of predictions) {
    if (item.yTrue === 1) {
      positives += 1;
    } else if (item.yTrue === 0) {
      negatives += 1;
    } else {
      return null;
    }
  }

  if (positives === 0 || negatives === 0) {
    return null;
  }

  const sorted = [...predictions].sort((a, b) => a.yPred - b.yPred);
  let rankSumPositives = 0;
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].yPred === sorted[i].yPred) {
      j += 1;
    }
    const averageRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k += 1) {
      if (sorted[k].yTrue === 1) {
        rankSumPositives += averageRank;
      }
    }
    i = j + 1;
  }

  const mannWhitneyU = rankSumPositives - (positives * (positives + 1)) / 2;
  const auc = mannWhitneyU / (positives * negatives);
  const clamped = Math.min(1, Math.max(0, auc));
  return Number(clamped.toFixed(6));
}

export function detectLeakedColumns(
  featureColumnsUsed: string[],
  forbiddenLeakColumns: string[],
): string[] {
  const forbiddenSet = new Set(forbiddenLeakColumns);
  const detected: string[] = [];
  const seen = new Set<string>();
  for (const column of featureColumnsUsed) {
    if (forbiddenSet.has(column) && !seen.has(column)) {
      seen.add(column);
      detected.push(column);
    }
  }
  return detected;
}

export function evaluateNotebookMetrics(params: {
  featureColumnsUsed: string[];
  forbiddenLeakColumns: string[];
  holdoutPredictions: HoldoutPrediction[];
  sqlQueriesPassed: number;
  sqlQueriesTotal: number;
}): {
  leakedColumnsDetected: string[];
  dataLeakageDetected: boolean;
  rmse: number;
  rocAuc: number | null;
  overallScorePct: number;
} {
  const leakedColumnsDetected = detectLeakedColumns(
    params.featureColumnsUsed,
    params.forbiddenLeakColumns,
  );
  const dataLeakageDetected = leakedColumnsDetected.length > 0;
  const rmse = computeRmse(params.holdoutPredictions);
  const rocAuc = computeRocAuc(params.holdoutPredictions);

  const modelScorePct =
    rocAuc !== null ? rocAuc * 100 : Math.min(100, Math.max(0, (1 - rmse) * 100));

  let baseScorePct = modelScorePct;
  if (params.sqlQueriesTotal > 0) {
    const sqlScorePct =
      Math.min(1, Math.max(0, params.sqlQueriesPassed / params.sqlQueriesTotal)) * 100;
    baseScorePct = modelScorePct * 0.75 + sqlScorePct * 0.25;
  }

  const penalizedScorePct = dataLeakageDetected
    ? baseScorePct - DATA_LEAKAGE_PENALTY_POINTS
    : baseScorePct;
  const overallScorePct = Number(Math.min(100, Math.max(0, penalizedScorePct)).toFixed(2));

  return {
    leakedColumnsDetected,
    dataLeakageDetected,
    rmse,
    rocAuc,
    overallScorePct,
  };
}

export function buildMlNotebookHarnessPayload(
  input: CreateMlNotebookHarnessParsed,
  tenantId: string,
  degradedMode: boolean,
): MlNotebookHarnessPayload {
  const startNs = process.hrtime.bigint();
  const metrics = evaluateNotebookMetrics({
    featureColumnsUsed: input.featureColumnsUsed,
    forbiddenLeakColumns: input.forbiddenLeakColumns,
    holdoutPredictions: input.holdoutPredictions,
    sqlQueriesPassed: input.sqlQueriesPassed,
    sqlQueriesTotal: input.sqlQueriesTotal,
  });

  const notebookDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    notebookRuntime: input.notebookRuntime,
    deterministicSeed: input.deterministicSeed,
    featureColumnsUsed: input.featureColumnsUsed,
    forbiddenLeakColumns: input.forbiddenLeakColumns,
    holdoutPredictions: input.holdoutPredictions,
    sqlQueriesPassed: input.sqlQueriesPassed,
    sqlQueriesTotal: input.sqlQueriesTotal,
  });

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const holdoutGradeLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

  return {
    candidateSessionId: input.candidateSessionId,
    notebookRuntime: input.notebookRuntime,
    deterministicSeed: input.deterministicSeed,
    harnessMode: degradedMode ? "STATIC_AST_CHECK_FALLBACK" : "SANDBOXED_KERNEL_EXECUTION",
    featureColumnsUsed: input.featureColumnsUsed,
    forbiddenLeakColumns: input.forbiddenLeakColumns,
    leakedColumnsDetected: metrics.leakedColumnsDetected,
    dataLeakageDetected: metrics.dataLeakageDetected,
    holdoutPredictions: input.holdoutPredictions,
    rmse: metrics.rmse,
    rocAuc: metrics.rocAuc,
    sqlQueriesPassed: input.sqlQueriesPassed,
    sqlQueriesTotal: input.sqlQueriesTotal,
    overallScorePct: metrics.overallScorePct,
    holdoutGradeLatencyMs,
    withinHoldoutSla: holdoutGradeLatencyMs < HOLDOUT_GRADE_SLA_MS,
    notebookDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
