import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  BIAS_AUDIT_TABLE_NAME,
  FOUR_FIFTHS_THRESHOLD,
  type BiasAuditPayload,
  type CohortAuditMetric,
  type CohortOutcome,
  type CreateBiasAuditParsed,
} from "./nyc_ll144_eu_ai_act_bias_audit_engine_schema";

export function createBiasAuditSupabaseRepository(): CoreStateRepository<BiasAuditPayload> {
  return createSupabaseStateRepository<BiasAuditPayload>(BIAS_AUDIT_TABLE_NAME);
}

/**
 * Abramowitz & Stegun 7.1.26 complementary error function (max error < 1.5e-7).
 * For 1 degree of freedom, P(Chi2 >= x) = erfc(sqrt(x / 2)).
 */
function erfcApprox(x: number): number {
  if (x <= 0) return 1;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t *
    (0.254829592 +
      t *
        (-0.284496736 +
          t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return Math.max(0, Math.min(1, poly * Math.exp(-x * x)));
}

const logFactorialCache: number[] = [0];

function logFactorial(n: number): number {
  if (n <= 1) return 0;
  for (let i = logFactorialCache.length; i <= n; i += 1) {
    logFactorialCache.push(logFactorialCache[i - 1] + Math.log(i));
  }
  return logFactorialCache[n];
}

function logCombination(n: number, k: number): number {
  if (k < 0 || k > n) return Number.NEGATIVE_INFINITY;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/**
 * Exact two-tailed Fisher's Exact Test p-value for a 2x2 contingency table:
 *   [[a, b],
 *    [c, d]]
 * Uses log-factorials and the hypergeometric distribution for numerical stability.
 */
export function compute2x2FisherExact(a: number, b: number, c: number, d: number): number {
  const total = a + b + c + d;
  const r1 = a + b;
  const r2 = c + d;
  const c1 = a + c;
  const c2 = b + d;
  if (total === 0 || r1 === 0 || r2 === 0 || c1 === 0 || c2 === 0) {
    return 1;
  }
  const denom = logCombination(total, c1);
  const logPObs = logCombination(r1, a) + logCombination(r2, c1 - a) - denom;
  const minX = Math.max(0, c1 - r2);
  const maxX = Math.min(r1, c1);
  const tolerance = 1e-12;

  let pValue = 0;
  for (let x = minX; x <= maxX; x += 1) {
    const logPX = logCombination(r1, x) + logCombination(r2, c1 - x) - denom;
    if (logPX <= logPObs + tolerance) {
      pValue += Math.exp(logPX);
    }
  }
  return Number(Math.max(0, Math.min(1, pValue)).toFixed(6));
}

export function compute2x2ChiSquare(a: number, b: number, c: number, d: number): {
  chiSquare: number;
  pValue: number;
} {
  const total = a + b + c + d;
  const r1 = a + b;
  const r2 = c + d;
  const c1 = a + c;
  const c2 = b + d;
  if (total === 0 || r1 === 0 || r2 === 0 || c1 === 0 || c2 === 0) {
    return { chiSquare: 0, pValue: 1 };
  }
  const num = total * Math.pow(a * d - b * c, 2);
  const den = r1 * r2 * c1 * c2;
  const chiSquare = Number((num / den).toFixed(6));

  const expA = (r1 * c1) / total;
  const expB = (r1 * c2) / total;
  const expC = (r2 * c1) / total;
  const expD = (r2 * c2) / total;
  const hasSmallExpectedCell = expA < 5 || expB < 5 || expC < 5 || expD < 5;

  const pValue = hasSmallExpectedCell
    ? compute2x2FisherExact(a, b, c, d)
    : Number(erfcApprox(Math.sqrt(chiSquare / 2)).toFixed(6));
  return { chiSquare, pValue };
}

export function computeMultiCohortChiSquare(cohorts: CohortOutcome[]): number {
  const totalApplicants = cohorts.reduce((sum, c) => sum + c.applicantsTotal, 0);
  const totalSelected = cohorts.reduce((sum, c) => sum + c.selectedCount, 0);
  const totalNotSelected = totalApplicants - totalSelected;
  if (totalApplicants === 0 || totalSelected === 0 || totalNotSelected === 0) {
    return 0;
  }
  let chi2 = 0;
  for (const cohort of cohorts) {
    const expSel = (cohort.applicantsTotal * totalSelected) / totalApplicants;
    const expNot = (cohort.applicantsTotal * totalNotSelected) / totalApplicants;
    const obsSel = cohort.selectedCount;
    const obsNot = cohort.applicantsTotal - cohort.selectedCount;
    if (expSel > 0) chi2 += Math.pow(obsSel - expSel, 2) / expSel;
    if (expNot > 0) chi2 += Math.pow(obsNot - expNot, 2) / expNot;
  }
  return Number(chi2.toFixed(6));
}

export function buildBiasAuditPayload(
  input: CreateBiasAuditParsed,
  tenantId: string,
  degradedMode: boolean,
): BiasAuditPayload {
  const rates = input.cohorts.map((c) => ({
    ...c,
    selectionRate: c.selectedCount / c.applicantsTotal,
  }));
  const reference = [...rates].sort((a, b) => b.selectionRate - a.selectionRate)[0];
  const highestRate = reference.selectionRate;

  const cohortMetrics: CohortAuditMetric[] = rates.map((c) => {
    const impactRatio =
      highestRate > 0 ? Number((c.selectionRate / highestRate).toFixed(6)) : 1;
    const { chiSquare, pValue } =
      c.cohortCode === reference.cohortCode
        ? { chiSquare: 0, pValue: 1 }
        : compute2x2ChiSquare(
            reference.selectedCount,
            reference.applicantsTotal - reference.selectedCount,
            c.selectedCount,
            c.applicantsTotal - c.selectedCount,
          );
    return {
      cohortCode: c.cohortCode,
      applicantsTotal: c.applicantsTotal,
      selectedCount: c.selectedCount,
      selectionRate: Number(c.selectionRate.toFixed(6)),
      impactRatioVsHighest: impactRatio,
      passesFourFifthsRule: impactRatio >= FOUR_FIFTHS_THRESHOLD,
      chiSquareVsReference: chiSquare,
      pValueApprox: pValue,
    };
  });

  const lowestImpactRatio = Math.min(...cohortMetrics.map((m) => m.impactRatioVsHighest));
  const adverseImpactDetected = cohortMetrics.some((m) => !m.passesFourFifthsRule);
  const overallChiSquare = computeMultiCohortChiSquare(input.cohorts);
  const complianceReportDigestSha256 = computeSha256Hex({
    tenantId,
    auditPeriodLabel: input.auditPeriodLabel,
    regimes: input.regimes,
    cohortMetrics,
    overallChiSquare,
  });

  return {
    auditPeriodLabel: input.auditPeriodLabel,
    regimes: input.regimes,
    auditMode: degradedMode ? "SUMMARY_ONLY_FALLBACK" : "FULL_STATISTICAL_ENGINE",
    referenceCohortCode: reference.cohortCode,
    highestSelectionRate: Number(highestRate.toFixed(6)),
    lowestImpactRatio,
    adverseImpactDetected,
    overallChiSquare,
    overallDegreesOfFreedom: Math.max(1, input.cohorts.length - 1),
    piiFieldsStored: 0,
    cohortMetrics,
    complianceReportDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
