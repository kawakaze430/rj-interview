import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const DB_QUERY_PLAN_LAB_FEATURE_ID = "R04-F59" as const;
export const DB_QUERY_PLAN_LAB_EVENT_TYPE =
  "com.vitatalent.r04.live_db_query_plan_concurrency_tuning_lab.v1" as const;
export const DB_QUERY_PLAN_LAB_EVENT_SOURCE =
  "/api/v2/rj_interview/live-db-query-plan-concurrency-tuning-lab" as const;
export const DB_QUERY_PLAN_LAB_TABLE_NAME = "rj_interview_db_query_plan_labs_f59" as const;
export const SPEEDUP_TARGET_FACTOR = 5;
export const BENCHMARK_SLA_MS = 10000;

export const DbEngineSchema = z.enum(["POSTGRES_17", "MYSQL_8"]);

export const CreateDbQueryPlanLabSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  engine: DbEngineSchema.default("POSTGRES_17"),
  rowCountSeeded: z.number().int().min(1000).default(10000000),
  baselineP95Ms: z.number().positive(),
  optimizedP95Ms: z.number().positive(),
  deadlocksBefore: z.number().int().min(0).default(0),
  deadlocksAfter: z.number().int().min(0).default(0),
  indexesAdded: z.array(z.string().trim().min(1).max(160)).max(50).default([]),
  benchmarkDurationMs: z.number().min(0).default(2400),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateDbQueryPlanLabSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteDbQueryPlanLabSchema = z.object({
  id: z.string().uuid(),
});

export type DbEngine = z.infer<typeof DbEngineSchema>;
export type CreateDbQueryPlanLabInput = z.input<typeof CreateDbQueryPlanLabSchema>;
export type CreateDbQueryPlanLabParsed = z.output<typeof CreateDbQueryPlanLabSchema>;

export interface DbQueryPlanLabPayload {
  candidateSessionId: string;
  engine: DbEngine;
  labMode: "LIVE_SANDBOX_BENCHMARK" | "STATIC_EXPLAIN_PLAN_FALLBACK";
  rowCountSeeded: number;
  baselineP95Ms: number;
  optimizedP95Ms: number;
  speedupFactor: number;
  meets5xSpeedupTarget: boolean;
  deadlocksBefore: number;
  deadlocksAfter: number;
  deadlocksEliminated: boolean;
  indexesAdded: string[];
  benchmarkDurationMs: number;
  withinBenchmarkSla: boolean;
  tuningScorePct: number;
  planDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type DbQueryPlanLabRow = CoreStateRow<DbQueryPlanLabPayload>;
