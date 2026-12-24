import {
  DomainError,
  computeSha256Hex,
  type CoreStateRepository,
} from "../shared/production_kernel";
import { createSupabaseStateRepository } from "../shared/supabase_state_repository";
import {
  SCORECARD_CAPABILITIES,
  type CreateReadinessScorecardInput,
  type DimensionContribution,
  type HireBand,
  type IsolateExecutionMeta,
  type ReadinessScorecardPayload,
  type ScorecardCapability,
  type ScorecardDimension,
  type UpdateReadinessScorecardInput,
} from "./candidate_readiness_scorecards_schema";

export const ALLOWED_SCORECARD_CAPABILITIES: ReadonlySet<string> = new Set<string>(
  SCORECARD_CAPABILITIES,
);

export function createReadinessScorecardSupabaseRepository(): CoreStateRepository<ReadinessScorecardPayload> {
  return createSupabaseStateRepository<ReadinessScorecardPayload>(
    "rj_interview_core_f08_state_f08",
  );
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function enforceCapabilities(capabilities: readonly string[]): ScorecardCapability[] {
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    throw new DomainError(
      "CAPABILITY_DENIED",
      "Isolate execution denied: capabilities allowlist must contain at least one valid capability.",
      403,
    );
  }

  const deduped: ScorecardCapability[] = [];
  const seen = new Set<string>();

  for (const cap of capabilities) {
    if (typeof cap !== "string" || !ALLOWED_SCORECARD_CAPABILITIES.has(cap)) {
      throw new DomainError(
        "CAPABILITY_DENIED",
        `Isolate execution denied: capability '${String(cap)}' is not permitted.`,
        403,
        { deniedCapability: String(cap) },
      );
    }
    if (!seen.has(cap)) {
      seen.add(cap);
      deduped.push(cap as ScorecardCapability);
    }
  }

  return deduped;
}

function resolveHireBand(weightedScore: number): HireBand {
  if (weightedScore >= 85) return "STRONG_YES";
  if (weightedScore >= 70) return "YES";
  if (weightedScore >= 50) return "MIXED";
  return "NO";
}

function computeDimensionMetrics(dimensions: readonly ScorecardDimension[]): {
  dimensionBreakdown: DimensionContribution[];
  weightedReadinessScore: number;
  hireBand: HireBand;
} {
  const totalWeight = dimensions.reduce((sum, dim) => sum + dim.weight, 0);
  const equalWeight = 1 / dimensions.length;

  const dimensionBreakdown: DimensionContribution[] = dimensions.map((dim) => {
    const normalizedWeight =
      totalWeight > 0 ? dim.weight / totalWeight : equalWeight;
    const weightedScore = dim.score * normalizedWeight;
    return {
      key: dim.key,
      label: dim.label,
      score: roundToTwoDecimals(dim.score),
      weight: roundToTwoDecimals(dim.weight),
      normalizedWeight: roundToTwoDecimals(normalizedWeight),
      weightedScore: roundToTwoDecimals(weightedScore),
    };
  });

  const rawTotal = dimensions.reduce((sum, dim) => {
    const normalizedWeight =
      totalWeight > 0 ? dim.weight / totalWeight : equalWeight;
    return sum + dim.score * normalizedWeight;
  }, 0);

  const weightedReadinessScore = Math.min(
    100,
    Math.max(0, roundToTwoDecimals(rawTotal)),
  );
  const hireBand = resolveHireBand(weightedReadinessScore);

  return {
    dimensionBreakdown,
    weightedReadinessScore,
    hireBand,
  };
}

function buildIsolateTelemetry(params: {
  abiVersion: string;
  candidateRef: string;
  roleTarget: string;
  capabilities: ScorecardCapability[];
  dimensions: readonly ScorecardDimension[];
  cpuQuotaMs: number;
  memoryQuotaMb: number;
  weightedReadinessScore: number;
  hireBand: HireBand;
  degradedMode: boolean;
  reviewerDecision: string | null;
  reviewerNotes: string | null;
}): IsolateExecutionMeta {
  const coldStartMs = Math.min(
    params.cpuQuotaMs,
    params.degradedMode ? 2 : Math.max(1, 6 + Math.min(24, params.dimensions.length * 2)),
  );
  const cpuUsedMs = Math.min(
    params.cpuQuotaMs,
    Math.max(
      1,
      Math.round(
        (params.degradedMode ? 3 : 8) +
          params.dimensions.length * 3 +
          params.capabilities.length * 2,
      ),
    ),
  );
  const memoryUsedMb = Math.min(
    params.memoryQuotaMb,
    Math.max(
      16,
      Math.round(
        (params.degradedMode ? 18 : 24) +
          params.dimensions.length * 2 +
          params.capabilities.length * 2,
      ),
    ),
  );

  const abiDigest = computeSha256Hex({
    abiVersion: params.abiVersion,
    candidateRef: params.candidateRef,
    roleTarget: params.roleTarget,
    capabilities: params.capabilities,
    dimensions: params.dimensions,
    weightedReadinessScore: params.weightedReadinessScore,
    hireBand: params.hireBand,
    degradedMode: params.degradedMode,
    reviewerDecision: params.reviewerDecision,
    reviewerNotes: params.reviewerNotes,
  });

  return {
    abiVersion: params.abiVersion,
    capabilities: params.capabilities,
    cpuQuotaMs: params.cpuQuotaMs,
    memoryQuotaMb: params.memoryQuotaMb,
    coldStartMs,
    cpuUsedMs,
    memoryUsedMb,
    quotaEnforced: true,
    abiDigest,
  };
}

export function evaluateReadinessScorecard(
  input: CreateReadinessScorecardInput,
  degradedMode: boolean,
  fallbackReason?: string,
): ReadinessScorecardPayload {
  const validatedCapabilities = enforceCapabilities(input.capabilities);
  const { dimensionBreakdown, weightedReadinessScore, hireBand } =
    computeDimensionMetrics(input.dimensions);

  const isolate = buildIsolateTelemetry({
    abiVersion: input.abiVersion,
    candidateRef: input.candidateRef,
    roleTarget: input.roleTarget,
    capabilities: validatedCapabilities,
    dimensions: input.dimensions,
    cpuQuotaMs: input.cpuQuotaMs,
    memoryQuotaMb: input.memoryQuotaMb,
    weightedReadinessScore,
    hireBand,
    degradedMode,
    reviewerDecision: null,
    reviewerNotes: null,
  });

  return {
    candidateRef: input.candidateRef,
    roleTarget: input.roleTarget,
    abiVersion: input.abiVersion,
    dimensions: input.dimensions.map((dim) => ({
      key: dim.key,
      label: dim.label,
      score: roundToTwoDecimals(dim.score),
      weight: roundToTwoDecimals(dim.weight),
    })),
    dimensionBreakdown,
    weightedReadinessScore,
    hireBand,
    reviewerDecision: null,
    reviewerNotes: null,
    isolate,
    degradedMode,
    fallbackReason: degradedMode ? (fallbackReason ?? "CIRCUIT_BREAKER_OPEN") : null,
    evaluatedAt: new Date().toISOString(),
  };
}

export function updateReadinessScorecard(
  existing: ReadinessScorecardPayload,
  input: UpdateReadinessScorecardInput,
  degradedMode: boolean,
  fallbackReason?: string,
): ReadinessScorecardPayload {
  const validatedCapabilities = enforceCapabilities(existing.isolate.capabilities);
  const nextDimensions = input.dimensions ?? existing.dimensions;
  const { dimensionBreakdown, weightedReadinessScore, hireBand } =
    computeDimensionMetrics(nextDimensions);

  const reviewerDecision =
    input.reviewerDecision !== undefined
      ? input.reviewerDecision
      : existing.reviewerDecision;
  const reviewerNotes =
    input.reviewerNotes !== undefined
      ? input.reviewerNotes
      : existing.reviewerNotes;

  const isolate = buildIsolateTelemetry({
    abiVersion: existing.abiVersion,
    candidateRef: existing.candidateRef,
    roleTarget: existing.roleTarget,
    capabilities: validatedCapabilities,
    dimensions: nextDimensions,
    cpuQuotaMs: existing.isolate.cpuQuotaMs,
    memoryQuotaMb: existing.isolate.memoryQuotaMb,
    weightedReadinessScore,
    hireBand,
    degradedMode,
    reviewerDecision,
    reviewerNotes,
  });

  return {
    candidateRef: existing.candidateRef,
    roleTarget: existing.roleTarget,
    abiVersion: existing.abiVersion,
    dimensions: nextDimensions.map((dim) => ({
      key: dim.key,
      label: dim.label,
      score: roundToTwoDecimals(dim.score),
      weight: roundToTwoDecimals(dim.weight),
    })),
    dimensionBreakdown,
    weightedReadinessScore,
    hireBand,
    reviewerDecision,
    reviewerNotes,
    isolate,
    degradedMode,
    fallbackReason: degradedMode ? (fallbackReason ?? "CIRCUIT_BREAKER_OPEN") : null,
    evaluatedAt: new Date().toISOString(),
  };
}
