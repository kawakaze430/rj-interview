import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const PERF_FEATURE_ID = "R04-F21" as const;
export const PERF_EVENT_TYPE =
  "com.vitatalent.r04.edge_caching_streaming_latency_optimization.v1" as const;
export const PERF_EVENT_SOURCE =
  "/api/v2/rj_interview/edge-caching-streaming-latency-optimization" as const;
export const PERF_TABLE_NAME = "rj_interview_perf_benchmark_runs_f21" as const;
export const PERF_REDUCTION_TARGET_PCT = 40;

export const CacheTierSchema = z.enum(["edge_lru", "redis_regional", "origin_bypass"]);

export const CreatePerfBenchmarkSchema = z.object({
  routeKey: z.string().trim().min(2).max(160),
  cacheTier: CacheTierSchema.default("edge_lru"),
  ttlSeconds: z.number().int().min(5).max(86400).default(120),
  singleflightEnabled: z.boolean().default(true),
  baselineP95Ms: z.number().finite().positive().max(60000),
  observedSamplesMs: z.array(z.number().finite().positive().max(60000)).min(1).max(500),
  coalescedRequests: z.number().int().min(0).default(0),
  cacheHits: z.number().int().min(0).default(0),
  cacheMisses: z.number().int().min(0).default(0),
  simulateDegraded: z.boolean().optional(),
});

export const UpdatePerfBenchmarkSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  ttlSeconds: z.number().int().min(5).max(86400).optional(),
  singleflightEnabled: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeletePerfBenchmarkSchema = z.object({
  id: z.string().uuid(),
});

export type CacheTier = z.infer<typeof CacheTierSchema>;
export type CreatePerfBenchmarkInput = z.input<typeof CreatePerfBenchmarkSchema>;
export type CreatePerfBenchmarkParsed = z.output<typeof CreatePerfBenchmarkSchema>;
export type UpdatePerfBenchmarkInput = z.infer<typeof UpdatePerfBenchmarkSchema>;

export interface PerfBenchmarkPayload {
  routeKey: string;
  cacheTier: CacheTier;
  effectiveCacheTier: CacheTier;
  ttlSeconds: number;
  singleflightEnabled: boolean;
  baselineP95Ms: number;
  optimizedP95Ms: number;
  latencyReductionPct: number;
  meetsReductionSla: boolean;
  cacheHitRatio: number;
  coalescedRequests: number;
  benchmarkDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PerfBenchmarkRow = CoreStateRow<PerfBenchmarkPayload>;
