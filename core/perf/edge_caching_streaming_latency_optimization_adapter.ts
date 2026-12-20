import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  PERF_REDUCTION_TARGET_PCT,
  PERF_TABLE_NAME,
  type CreatePerfBenchmarkParsed,
  type PerfBenchmarkPayload,
} from "./edge_caching_streaming_latency_optimization_schema";

export function createPerfBenchmarkSupabaseRepository(): CoreStateRepository<PerfBenchmarkPayload> {
  return createSupabaseStateRepository<PerfBenchmarkPayload>(PERF_TABLE_NAME);
}

export function computeP95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return Number(sorted[idx].toFixed(3));
}

export function evaluatePerfBenchmark(
  input: CreatePerfBenchmarkParsed,
  degradedMode: boolean,
): PerfBenchmarkPayload {
  const optimizedP95Ms = computeP95(input.observedSamplesMs);
  const rawReduction =
    ((input.baselineP95Ms - optimizedP95Ms) / input.baselineP95Ms) * 100;
  const latencyReductionPct = Number(rawReduction.toFixed(2));
  const totalLookups = input.cacheHits + input.cacheMisses;
  const cacheHitRatio =
    totalLookups > 0 ? Number((input.cacheHits / totalLookups).toFixed(4)) : 0;

  const effectiveCacheTier = degradedMode ? "origin_bypass" : input.cacheTier;
  const benchmarkDigestSha256 = computeSha256Hex({
    routeKey: input.routeKey,
    effectiveCacheTier,
    baselineP95Ms: input.baselineP95Ms,
    optimizedP95Ms,
    latencyReductionPct,
    cacheHitRatio,
  });

  return {
    routeKey: input.routeKey,
    cacheTier: input.cacheTier,
    effectiveCacheTier,
    ttlSeconds: input.ttlSeconds,
    singleflightEnabled: degradedMode ? false : input.singleflightEnabled,
    baselineP95Ms: input.baselineP95Ms,
    optimizedP95Ms,
    latencyReductionPct,
    meetsReductionSla: !degradedMode && latencyReductionPct >= PERF_REDUCTION_TARGET_PCT,
    cacheHitRatio,
    coalescedRequests: input.coalescedRequests,
    benchmarkDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
