import { check, requireAdmin, type Actor } from "../../core/review/access";
import { computeSha256Hex, computeHmacSha256Hex, timingSafeEqualHex, DomainError } from "../../core/shared/production_kernel";
import type { Setup, Edit, Study, CohortSample } from "./post_hire_90_180_day_predictive_validity_tracker_schema";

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
  return Math.max(0, Math.min(1, p));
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
  // Translate before averaging. A sum of the same decimal can round away
  // from its true mean and manufacture a perfect correlation.
  const center = (values: number[]) => {
    const deltas = values.map(value => value - values[0]);
    const scale = deltas.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
    if (!scale) return null;
    const scaled = deltas.map(value => value / scale);
    const mean = scaled.reduce((a,b) => a+b, 0) / n;
    return scaled.map(value => value - mean);
  };
  const x = center(xs), y = center(ys);
  if (!x || !y) return { r: 0, denom: 0 };
  const inner = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value*b[i], 0);
  const denom = Math.sqrt(inner(x,x)*inner(y,y));
  const r = denom === 0 ? 0 : Math.max(-1, Math.min(1, inner(x,y)/denom));
  return { r, denom };
}

export interface PredictiveValidityStats {
  sampleSize: number;
  meanInterviewScore: number;
  meanHrisRating: number;
  pearsonR: number;
  spearmanRho: number;
  tStatistic: number | null;
  pearson95: [number,number];
  pValue: number;
  statisticallySignificant: boolean;
  reviewWeakSignal: boolean;
}

export function computePredictiveValidityStats(samples: CohortSample[]): PredictiveValidityStats | null {
  const n = samples.length;
  if (n < 50) return null;
  const interviewScores = samples.map((s) => s.interviewScore);
  const hrisRatings = samples.map((s) => s.hrisPerformanceRating);
  const meanX = interviewScores.reduce((sum, v) => sum + v, 0) / n;
  const meanY = hrisRatings.reduce((sum, v) => sum + v, 0) / n;

  const { r: rawR, denom } = computePearsonCorrelation(interviewScores, hrisRatings);
  const { r: rawSpearman } = computePearsonCorrelation(
    computeAverageRanks(interviewScores),
    computeAverageRanks(hrisRatings),
  );
  if (!denom) return null;
  const degreesOfFreedom = n - 2;

  let tStat: number | null = null;
  let pValue = 1;
  if (denom > 0 && degreesOfFreedom > 0) {
    const oneMinusR2 = 1 - rawR * rawR;
    if (oneMinusR2 <= 1e-12) {
      // Perfect correlation has no finite t statistic.
      pValue = 0;
    } else {
      tStat = rawR * Math.sqrt(degreesOfFreedom / oneMinusR2);
      pValue = approximateTwoTailedPValue(tStat, degreesOfFreedom);
    }
  }

  const pearsonR = Number(rawR.toFixed(6));
  const spearmanRho = Number(rawSpearman.toFixed(6));
  const tStatistic = tStat === null ? null : Number(tStat.toFixed(6));
  const z = Math.atanh(rawR);
  const margin = 1.95996398454 / Math.sqrt(n-3);

  return {
    sampleSize: n,
    meanInterviewScore: Number(meanX.toFixed(4)),
    meanHrisRating: Number(meanY.toFixed(4)),
    pearsonR,
    spearmanRho,
    tStatistic,
    pValue,
    pearson95: [Math.tanh(z-margin),Math.tanh(z+margin)],
    statisticallySignificant: pValue < 0.05,
    reviewWeakSignal: Math.abs(rawR) < 0.15 && Math.abs(Math.tanh(Math.abs(z)+margin)) < 0.3,
  };
}

export function freeze(input: Setup, a: Actor): Study {
  requireAdmin(a);
  const { interviews, ...meta } = input;
  const rows: Study["rows"] = {};
  for (const i of interviews) rows[computeSha256Hex([a.tenantId,input.cohort,i.token])] =
    { score: i.score, ...(i.questions ? { questions: i.questions } : {}), rating: null, censored: false };
  return { ...meta, rows, version: 0 };
}
export function authenticateFeed(input: Extract<Edit,{action:"r03"}>, a: Actor,
  key = process.env.RJ_R03_OUTCOMES_SECRET?.trim(), now = Date.now()) {
  const { signature, ...event } = input;
  if (!key || key.length < 32) throw new DomainError("R03_CONFIG","Outcome intake unavailable.",503);
  const expected = computeHmacSha256Hex({ purpose:"r03.outcomes.v1", workspace:a.tenantId, event },key);
  if (Math.abs(now-event.sentAt)>300000 || !timingSafeEqualHex(signature,expected)) {
    throw new DomainError("R03_SIGNATURE","Unverified HRIS event.",403);
  }
}
export function ingest(v: Study, input: Edit, a: Actor): Study {
  requireAdmin(a);
  const rows = { ...v.rows };
  const key = (token: string) => computeSha256Hex([a.tenantId, v.cohort, token]);
  if (input.action === "withdraw") {
    delete rows[key(input.token)];
    return { ...v, rows };
  }
  if (input.action === "r03") {
    authenticateFeed(input,a);
    check(input.cohort === v.cohort && input.horizonDays === v.horizonDays, "Wrong HRIS cohort or window.");
  }
  check(input.rubricVersion === v.rubricVersion && input.version > v.version, "Stale or mismatched outcome revision.");
  for (const outcome of input.outcomes) {
    const id = key(outcome.token);
    check(rows[id], "Only retained interviews can be joined.");
    if (!outcome.consent) { delete rows[id]; continue; }
    const censored = outcome.day !== v.horizonDays;
    rows[id] = { ...rows[id], censored, rating: censored ? null : outcome.rating };
  }
  return { ...v, rows, version: input.version };
}
export function summary(v: Study, a: Actor) {
  requireAdmin(a);
  const all = Object.values(v.rows);
  const pairs = all.flatMap(row => row.rating === null ? [] : [{ interviewScore: row.score, hrisPerformanceRating: row.rating }]);
  const result = computePredictiveValidityStats(pairs);
  const meta = { horizon: v.horizonDays, sourceRevision: v.version, rubricVersion: v.rubricVersion };
  if (!result) return { ...meta, suppressed: true };
  const groups = new Map<string, CohortSample[]>();
  for (const row of all) {
    if (row.rating === null) continue;
    for (const q of row.questions ?? []) {
      const samples = groups.get(q.questionId) ?? [];
      samples.push({ interviewScore: q.score, hrisPerformanceRating: row.rating });
      groups.set(q.questionId, samples);
    }
  }
  // Apply the same disclosure and uncertainty rules to each question.
  const questions = Array.from(groups).flatMap(([questionId, samples]) => {
    const stats = computePredictiveValidityStats(samples);
    return stats ? [{ questionId, stats, recommendation: stats.reviewWeakSignal
      ? "REVIEW_FOR_PRUNING" : "NO_RECOMMENDATION" }] : [];
  });
  return { ...meta, suppressed: false, questions, dimension: v.dimension, methodology: "Pearson 95% Fisher interval and two-sided t test, Spearman midranks",
    missingOrCensored: all.length - pairs.length, result };
}
