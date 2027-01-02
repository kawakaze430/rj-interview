import type { CoreStateRepository } from "../../core/shared/production_kernel";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import type {
  CreateTelemetryWindowInput,
  SampledSpanRecord,
  SamplingReason,
  SpanSample,
  TelemetryWindowMetrics,
  TelemetryWindowPayload,
} from "./r07_telemetry_error_usage_metering_hook_schema";

export const TELEMETRY_TABLE_NAME =
  "rj_interview_telemetry_slo_windows_f11" as const;

export function createTelemetrySupabaseRepository(): CoreStateRepository<TelemetryWindowPayload> {
  return createSupabaseStateRepository<TelemetryWindowPayload>(
    TELEMETRY_TABLE_NAME,
  );
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Computes the nearest-rank percentile on a non-empty sorted ascending array.
 */
export function computePercentile(
  sortedValues: readonly number[],
  percentile: number,
): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const clamped = Math.min(Math.max(percentile, 0), 1);
  const index = Math.max(0, Math.ceil(clamped * sortedValues.length) - 1);
  return roundTo(sortedValues[index] ?? 0, 2);
}

/**
 * Deterministic hash-based bucket in [0, 1) derived from serviceName, traceId, and spanName.
 */
export function computeDeterministicSampleBucket(
  serviceName: string,
  span: Pick<SpanSample, "traceId" | "spanName">,
): number {
  const digest = computeSha256Hex(
    `${serviceName}:${span.traceId}:${span.spanName}`,
  );
  const uint32 = Number.parseInt(digest.slice(0, 8), 16);
  return roundTo(uint32 / 0x100000000, 6);
}

export function shouldRetainHeadSample(
  bucket: number,
  headSampleRate: number,
): boolean {
  if (headSampleRate <= 0) return false;
  if (headSampleRate >= 1) return true;
  return bucket < headSampleRate;
}

/**
 * Evaluates a telemetry window using head + tail adaptive sampling:
 * - 100% tail retention for error spans (statusCode >= 500)
 * - 100% tail retention for high-latency spans (durationMs >= latencyThresholdMs)
 * - 100% tail retention for cost anomalies (costUsd >= costAnomalyUsd)
 * - Deterministic head sampling for healthy spans based on headSampleRate
 */
export function evaluateTelemetryWindow(
  input: CreateTelemetryWindowInput,
): {
  metrics: TelemetryWindowMetrics;
  retainedSpans: SampledSpanRecord[];
} {
  const durations: number[] = [];
  const retainedSpans: SampledSpanRecord[] = [];

  let errorSpansCount = 0;
  let highLatencySpansCount = 0;
  let costAnomalySpansCount = 0;
  let headSampledHealthyCount = 0;
  let totalCostUsd = 0;

  for (const span of input.spans) {
    durations.push(span.durationMs);
    if (typeof span.costUsd === "number") {
      totalCostUsd += span.costUsd;
    }

    const tailReasons: SamplingReason[] = [];
    if (span.statusCode >= 500) {
      errorSpansCount += 1;
      tailReasons.push("tail_error");
    }
    if (span.durationMs >= input.latencyThresholdMs) {
      highLatencySpansCount += 1;
      tailReasons.push("tail_high_latency");
    }
    if (
      typeof span.costUsd === "number" &&
      span.costUsd >= input.costAnomalyUsd
    ) {
      costAnomalySpansCount += 1;
      tailReasons.push("tail_cost_anomaly");
    }

    const deterministicBucket = computeDeterministicSampleBucket(
      input.serviceName,
      span,
    );

    if (tailReasons.length > 0) {
      retainedSpans.push({
        ...span,
        retainedBy: tailReasons,
        samplingTier: "tail",
        deterministicBucket,
      });
    } else if (shouldRetainHeadSample(deterministicBucket, input.headSampleRate)) {
      headSampledHealthyCount += 1;
      retainedSpans.push({
        ...span,
        retainedBy: ["head_sample"],
        samplingTier: "head",
        deterministicBucket,
      });
    }
  }

  durations.sort((a, b) => a - b);

  const totalSpans = input.spans.length;
  const retainedSpansCount = retainedSpans.length;
  const droppedSpansCount = totalSpans - retainedSpansCount;
  const errorRate = totalSpans > 0 ? roundTo(errorSpansCount / totalSpans, 6) : 0;
  const p50LatencyMs = computePercentile(durations, 0.5);
  const p95LatencyMs = computePercentile(durations, 0.95);
  const maxLatencyMs =
    durations.length > 0 ? roundTo(durations[durations.length - 1] ?? 0, 2) : 0;
  const totalMeteredCostUsd = roundTo(totalCostUsd, 6);
  const effectiveSampleRate =
    totalSpans > 0 ? roundTo(retainedSpansCount / totalSpans, 6) : 0;
  const hasAnomaly =
    errorSpansCount > 0 ||
    highLatencySpansCount > 0 ||
    costAnomalySpansCount > 0;
  const sloBreached =
    errorRate >= 0.05 ||
    p95LatencyMs >= input.latencyThresholdMs ||
    costAnomalySpansCount > 0;

  return {
    metrics: {
      totalSpans,
      retainedSpansCount,
      droppedSpansCount,
      errorSpansCount,
      highLatencySpansCount,
      costAnomalySpansCount,
      headSampledHealthyCount,
      errorRate,
      p50LatencyMs,
      p95LatencyMs,
      maxLatencyMs,
      totalMeteredCostUsd,
      effectiveSampleRate,
      hasAnomaly,
      sloBreached,
    },
    retainedSpans,
  };
}
