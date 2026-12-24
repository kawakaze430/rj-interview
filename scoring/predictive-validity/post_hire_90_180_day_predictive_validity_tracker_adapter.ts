import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  PREDICTIVE_VALIDITY_TABLE_NAME,
  PRUNE_R_THRESHOLD,
  SIGNIFICANCE_ALPHA,
  type CohortSample,
  type CreatePredictiveValidityParsed,
  type PredictiveValidityPayload,
} from "./post_hire_90_180_day_predictive_validity_tracker_schema";

export function createPredictiveValiditySupabaseRepository(): CoreStateRepository<PredictiveValidityPayload> {
  return createSupabaseStateRepository<PredictiveValidityPayload>(PREDICTIVE_VALIDITY_TABLE_NAME);
}

/**
 * Lanczos approximation of the natural logarithm of the Gamma function (g = 7, n = 9).
 */
function logGamma(z: number): number {
  const coeffs = [
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const t = z - 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < coeffs.length; i += 1) {
    const c = coeffs[i];
    if (c !== undefined) {
      x += c / (t + i + 1);
    }
  }
  const w = t + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (t + 0.5) * Math.log(w) - w + Math.log(x);
}

/**
 * Modified Lentz's continued fraction for the regularized incomplete beta function I_x(a, b).
 */
function betaContinuedFraction(x: number, a: number, b: number): number {
  const maxIterations = 200;
  const eps = 3e-12;
  const fpMin = 1e-30;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= maxIterations; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;

    if (Math.abs(del - 1) < eps) {
      break;
    }
  }
  return h;
}

/**
 * Regularized incomplete beta function I_x(a, b).
 */
function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lnBt =
    logGamma(a + b) -
    logGamma(a) -
    logGamma(b) +
    a * Math.log(x) +
    b * Math.log(1 - x);
  const bt = Math.exp(lnBt);
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(x, a, b)) / a;
  }
  return 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b;
}

/**
 * Exact two-tailed Student's t-distribution p-value: I_{df/(df+t^2)}(df/2, 1/2).
 */
function approximateTwoTailedPValue(tStatistic: number, degreesOfFreedom: number): number {
  if (degreesOfFreedom <= 0 || !Number.isFinite(tStatistic)) {
    return degreesOfFreedom <= 0 ? 1 : 0;
  }
  const x = degreesOfFreedom / (degreesOfFreedom + tStatistic * tStatistic);
  const p = regularizedIncompleteBeta(x, degreesOfFreedom / 2, 0.5);
  return Number(Math.max(0, Math.min(1, p)).toFixed(6));
}

function computeAverageRanks(values: number[]): number[] {
  const indexed = values.map((value, index) => ({ value, index }));
  indexed.sort((a, b) => a.value - b.value);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < indexed.length) {
    const start = indexed[i];
    if (!start) break;
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]?.value === start.value) {
      j += 1;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) {
      const item = indexed[k];
      if (item) ranks[item.index] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

function computePearsonCorrelation(xs: number[], ys: number[]): { r: number; denom: number } {
  const n = xs.length;
  if (n === 0 || n !== ys.length) return { r: 0, denom: 0 };
  const meanX = xs.reduce((sum, v) => sum + v, 0) / n;
  const meanY = ys.reduce((sum, v) => sum + v, 0) / n;
  let covXY = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = (xs[i] ?? 0) - meanX;
    const dy = (ys[i] ?? 0) - meanY;
    covXY += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  const r = denom === 0 ? 0 : Math.max(-1, Math.min(1, covXY / denom));
  return { r, denom };
}

export interface PredictiveValidityStats {
  sampleSize: number;
  meanInterviewScore: number;
  meanHrisRating: number;
  pearsonR: number;
  spearmanRho: number;
  tStatistic: number;
  pValue: number;
  statisticallySignificant: boolean;
  recommendPrune: boolean;
}

export function computePredictiveValidityStats(samples: CohortSample[]): PredictiveValidityStats {
  const n = samples.length;
  const interviewScores = samples.map((s) => s.interviewScore);
  const hrisRatings = samples.map((s) => s.hrisPerformanceRating);
  const meanX = interviewScores.reduce((sum, v) => sum + v, 0) / n;
  const meanY = hrisRatings.reduce((sum, v) => sum + v, 0) / n;

  const { r: rawR, denom } = computePearsonCorrelation(interviewScores, hrisRatings);
  const { r: rawSpearman } = computePearsonCorrelation(
    computeAverageRanks(interviewScores),
    computeAverageRanks(hrisRatings),
  );
  const degreesOfFreedom = n - 2;

  let tStat = 0;
  let pValue = 1;
  if (denom > 0 && degreesOfFreedom > 0) {
    const oneMinusR2 = 1 - rawR * rawR;
    if (oneMinusR2 <= 1e-12) {
      tStat = rawR >= 0 ? 999 : -999;
      pValue = 0;
    } else {
      tStat = rawR * Math.sqrt(degreesOfFreedom / oneMinusR2);
      pValue = approximateTwoTailedPValue(tStat, degreesOfFreedom);
    }
  }

  const pearsonR = Number(rawR.toFixed(6));
  const spearmanRho = Number(rawSpearman.toFixed(6));
  const tStatistic = Number(tStat.toFixed(6));

  return {
    sampleSize: n,
    meanInterviewScore: Number(meanX.toFixed(4)),
    meanHrisRating: Number(meanY.toFixed(4)),
    pearsonR,
    spearmanRho,
    tStatistic,
    pValue,
    statisticallySignificant: pValue < SIGNIFICANCE_ALPHA,
    recommendPrune: pearsonR < PRUNE_R_THRESHOLD,
  };
}

export function buildPredictiveValidityPayload(
  input: CreatePredictiveValidityParsed,
  tenantId: string,
  degradedMode: boolean,
): PredictiveValidityPayload {
  const stats = computePredictiveValidityStats(input.cohortSamples);
  const trackerMode: PredictiveValidityPayload["trackerMode"] = degradedMode
    ? "DESCRIPTIVE_ONLY_FALLBACK"
    : "PEARSON_SIGNIFICANCE_ENGINE";

  const validityDigestSha256 = computeSha256Hex({
    tenantId,
    rubricDimensionKey: input.rubricDimensionKey,
    horizonDays: input.horizonDays,
    trackerMode,
    sampleSize: stats.sampleSize,
    pearsonR: stats.pearsonR,
    spearmanRho: stats.spearmanRho,
    pValue: stats.pValue,
  });

  return {
    rubricDimensionKey: input.rubricDimensionKey,
    horizonDays: input.horizonDays,
    trackerMode,
    sampleSize: stats.sampleSize,
    meanInterviewScore: stats.meanInterviewScore,
    meanHrisRating: stats.meanHrisRating,
    pearsonR: stats.pearsonR,
    spearmanRho: stats.spearmanRho,
    tStatistic: stats.tStatistic,
    pValue: stats.pValue,
    statisticallySignificant: stats.statisticallySignificant,
    recommendPrune: stats.recommendPrune,
    validityDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
