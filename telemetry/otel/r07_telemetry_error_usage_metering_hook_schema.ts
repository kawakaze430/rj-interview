import { z } from "zod";

export const SpanSampleSchema = z.object({
  traceId: z.string().trim().min(1).max(128),
  spanName: z.string().trim().min(1).max(200),
  durationMs: z.number().finite().min(0),
  statusCode: z.number().int().min(100).max(599),
  costUsd: z.number().finite().min(0).optional(),
  errorMessage: z.string().trim().max(2000).optional(),
});

export const CreateTelemetryWindowSchema = z.object({
  serviceName: z.string().trim().min(1).max(128),
  windowSeconds: z.number().int().min(10).max(3600).default(60),
  headSampleRate: z.number().finite().min(0).max(1).default(0.1),
  latencyThresholdMs: z.number().finite().min(10).default(500),
  costAnomalyUsd: z.number().finite().min(0).default(0.5),
  spans: z.array(SpanSampleSchema).min(1).max(200),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateTelemetryWindowSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  acknowledgeAnomaly: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(2000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteTelemetryWindowSchema = z.object({
  id: z.string().uuid(),
});

export type SpanSample = z.infer<typeof SpanSampleSchema>;
export type CreateTelemetryWindowInput = z.infer<
  typeof CreateTelemetryWindowSchema
>;
export type UpdateTelemetryWindowInput = z.infer<
  typeof UpdateTelemetryWindowSchema
>;
export type DeleteTelemetryWindowInput = z.infer<
  typeof DeleteTelemetryWindowSchema
>;

export type SamplingReason =
  | "tail_error"
  | "tail_high_latency"
  | "tail_cost_anomaly"
  | "head_sample";

export interface SampledSpanRecord extends SpanSample {
  retainedBy: SamplingReason[];
  samplingTier: "tail" | "head";
  deterministicBucket: number;
}

export interface TelemetryWindowMetrics {
  totalSpans: number;
  retainedSpansCount: number;
  droppedSpansCount: number;
  errorSpansCount: number;
  highLatencySpansCount: number;
  costAnomalySpansCount: number;
  headSampledHealthyCount: number;
  errorRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  maxLatencyMs: number;
  totalMeteredCostUsd: number;
  effectiveSampleRate: number;
  hasAnomaly: boolean;
  sloBreached: boolean;
}

export interface TelemetryWindowPayload {
  serviceName: string;
  windowSeconds: number;
  headSampleRate: number;
  latencyThresholdMs: number;
  costAnomalyUsd: number;
  metrics: TelemetryWindowMetrics;
  retainedSpans: SampledSpanRecord[];
  anomalyAcknowledged: boolean;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  reviewerNotes: string | null;
  degradedMode: boolean;
  degradedReason: string | null;
}
