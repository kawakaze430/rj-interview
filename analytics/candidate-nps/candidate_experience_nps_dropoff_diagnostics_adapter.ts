import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CANDIDATE_NPS_TABLE_NAME,
  LATENCY_SPIKE_THRESHOLD_MS,
  type CandidateNpsDiagnosticsPayload,
  type CreateCandidateNpsDiagnosticsParsed,
  type DropOffStepSummary,
  type SurveyResponseItem,
} from "./candidate_experience_nps_dropoff_diagnostics_schema";

export function createCandidateNpsDiagnosticsSupabaseRepository(): CoreStateRepository<CandidateNpsDiagnosticsPayload> {
  return createSupabaseStateRepository<CandidateNpsDiagnosticsPayload>(CANDIDATE_NPS_TABLE_NAME);
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(2));
}

export interface CandidateNpsDiagnosticsStats {
  totalResponses: number;
  promotersCount: number;
  passivesCount: number;
  detractorsCount: number;
  npsScore: number;
  completionRatePct: number;
  dropOffRatePct: number;
  micFailureRatePct: number;
  latencySpikeDropOffRatePct: number;
  topDropOffSteps: DropOffStepSummary[];
}

export function computeCandidateNpsDiagnosticsStats(
  responses: SurveyResponseItem[],
): CandidateNpsDiagnosticsStats {
  const n = responses.length;
  let promotersCount = 0;
  let passivesCount = 0;
  let detractorsCount = 0;
  let completedCount = 0;
  let dropOffCount = 0;
  let micFailureCount = 0;
  let latencyOrMicDropOffCount = 0;

  const stepAgg = new Map<string, { dropOffCount: number; micFailures: number; latencySum: number }>();

  for (const item of responses) {
    if (item.npsScore >= 9) {
      promotersCount += 1;
    } else if (item.npsScore >= 7) {
      passivesCount += 1;
    } else {
      detractorsCount += 1;
    }

    if (item.micFailureDetected) {
      micFailureCount += 1;
    }

    if (item.completedInterview) {
      completedCount += 1;
    } else {
      dropOffCount += 1;
      if (item.p95LatencyMs >= LATENCY_SPIKE_THRESHOLD_MS || item.micFailureDetected) {
        latencyOrMicDropOffCount += 1;
      }
      const stepKey = item.dropOffStep && item.dropOffStep.length > 0 ? item.dropOffStep : "UNKNOWN";
      const existing = stepAgg.get(stepKey) ?? { dropOffCount: 0, micFailures: 0, latencySum: 0 };
      existing.dropOffCount += 1;
      if (item.micFailureDetected) {
        existing.micFailures += 1;
      }
      existing.latencySum += item.p95LatencyMs;
      stepAgg.set(stepKey, existing);
    }
  }

  const npsScore = n > 0 ? Math.round(((promotersCount - detractorsCount) / n) * 100) : 0;

  const topDropOffSteps: DropOffStepSummary[] = Array.from(stepAgg.entries())
    .map(([step, agg]) => ({
      step,
      dropOffCount: agg.dropOffCount,
      micFailures: agg.micFailures,
      avgP95LatencyMs: Number((agg.latencySum / agg.dropOffCount).toFixed(2)),
    }))
    .sort((a, b) => {
      if (b.dropOffCount !== a.dropOffCount) return b.dropOffCount - a.dropOffCount;
      if (b.micFailures !== a.micFailures) return b.micFailures - a.micFailures;
      return b.avgP95LatencyMs - a.avgP95LatencyMs;
    });

  return {
    totalResponses: n,
    promotersCount,
    passivesCount,
    detractorsCount,
    npsScore,
    completionRatePct: roundPct(completedCount, n),
    dropOffRatePct: roundPct(dropOffCount, n),
    micFailureRatePct: roundPct(micFailureCount, n),
    latencySpikeDropOffRatePct: roundPct(latencyOrMicDropOffCount, dropOffCount),
    topDropOffSteps,
  };
}

export function buildCandidateNpsDiagnosticsPayload(
  input: CreateCandidateNpsDiagnosticsParsed,
  tenantId: string,
  degradedMode: boolean,
): CandidateNpsDiagnosticsPayload {
  const stats = computeCandidateNpsDiagnosticsStats(input.surveyResponses);
  const diagnosticsMode: CandidateNpsDiagnosticsPayload["diagnosticsMode"] = degradedMode
    ? "SURVEY_ONLY_FALLBACK"
    : "FULL_NPS_TELEMETRY_ENGINE";

  const diagnosticsDigestSha256 = computeSha256Hex({
    tenantId,
    cohortLabel: input.cohortLabel,
    diagnosticsMode,
    totalResponses: stats.totalResponses,
    promotersCount: stats.promotersCount,
    passivesCount: stats.passivesCount,
    detractorsCount: stats.detractorsCount,
    npsScore: stats.npsScore,
    completionRatePct: stats.completionRatePct,
    dropOffRatePct: stats.dropOffRatePct,
    micFailureRatePct: stats.micFailureRatePct,
    latencySpikeDropOffRatePct: stats.latencySpikeDropOffRatePct,
    topDropOffSteps: stats.topDropOffSteps,
  });

  return {
    cohortLabel: input.cohortLabel,
    diagnosticsMode,
    totalResponses: stats.totalResponses,
    promotersCount: stats.promotersCount,
    passivesCount: stats.passivesCount,
    detractorsCount: stats.detractorsCount,
    npsScore: stats.npsScore,
    completionRatePct: stats.completionRatePct,
    dropOffRatePct: stats.dropOffRatePct,
    micFailureRatePct: stats.micFailureRatePct,
    latencySpikeDropOffRatePct: stats.latencySpikeDropOffRatePct,
    topDropOffSteps: stats.topDropOffSteps,
    diagnosticsDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
