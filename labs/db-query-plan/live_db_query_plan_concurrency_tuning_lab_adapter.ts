import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  BENCHMARK_SLA_MS,
  DB_QUERY_PLAN_LAB_TABLE_NAME,
  SPEEDUP_TARGET_FACTOR,
  type CreateDbQueryPlanLabParsed,
  type DbQueryPlanLabPayload,
} from "./live_db_query_plan_concurrency_tuning_lab_schema";

export function createDbQueryPlanLabSupabaseRepository(): CoreStateRepository<DbQueryPlanLabPayload> {
  return createSupabaseStateRepository<DbQueryPlanLabPayload>(DB_QUERY_PLAN_LAB_TABLE_NAME);
}

export function computeTuningScorePct(params: {
  speedupFactor: number;
  deadlocksEliminated: boolean;
  deadlocksBefore: number;
  deadlocksAfter: number;
  withinBenchmarkSla: boolean;
  indexesAddedCount: number;
}): number {
  const speedupPoints = Math.min(50, (params.speedupFactor / SPEEDUP_TARGET_FACTOR) * 50);
  const slaPoints = params.withinBenchmarkSla ? 15 : 0;
  const indexPoints = params.indexesAddedCount > 0 ? 10 : 0;

  let total: number;
  if (params.deadlocksBefore === 0 && params.deadlocksAfter === 0) {
    // No deadlocks existed to eliminate: normalize the remaining 75-point rubric fairly.
    total = ((speedupPoints + slaPoints + indexPoints) / 75) * 100;
  } else {
    const deadlockPoints = params.deadlocksBefore > 0 && params.deadlocksAfter === 0
      ? params.deadlocksEliminated
        ? 25
        : 0
      : params.deadlocksBefore > 0 && params.deadlocksAfter < params.deadlocksBefore
        ? 12.5
        : 0;
    total = speedupPoints + deadlockPoints + slaPoints + indexPoints;
  }

  return Number(Math.min(100, Math.max(0, total)).toFixed(2));
}

export function buildDbQueryPlanLabPayload(
  input: CreateDbQueryPlanLabParsed,
  tenantId: string,
  degradedMode: boolean,
): DbQueryPlanLabPayload {
  const speedupFactor = Number((input.baselineP95Ms / input.optimizedP95Ms).toFixed(2));
  const meets5xSpeedupTarget = speedupFactor >= SPEEDUP_TARGET_FACTOR;
  const deadlocksEliminated = input.deadlocksBefore > 0 && input.deadlocksAfter === 0;
  const withinBenchmarkSla = input.benchmarkDurationMs < BENCHMARK_SLA_MS;
  const tuningScorePct = computeTuningScorePct({
    speedupFactor,
    deadlocksEliminated,
    deadlocksBefore: input.deadlocksBefore,
    deadlocksAfter: input.deadlocksAfter,
    withinBenchmarkSla,
    indexesAddedCount: input.indexesAdded.length,
  });

  const planDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    engine: input.engine,
    rowCountSeeded: input.rowCountSeeded,
    baselineP95Ms: input.baselineP95Ms,
    optimizedP95Ms: input.optimizedP95Ms,
    deadlocksBefore: input.deadlocksBefore,
    deadlocksAfter: input.deadlocksAfter,
    indexesAdded: input.indexesAdded,
    benchmarkDurationMs: input.benchmarkDurationMs,
    speedupFactor,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    engine: input.engine,
    labMode: degradedMode ? "STATIC_EXPLAIN_PLAN_FALLBACK" : "LIVE_SANDBOX_BENCHMARK",
    rowCountSeeded: input.rowCountSeeded,
    baselineP95Ms: input.baselineP95Ms,
    optimizedP95Ms: input.optimizedP95Ms,
    speedupFactor,
    meets5xSpeedupTarget,
    deadlocksBefore: input.deadlocksBefore,
    deadlocksAfter: input.deadlocksAfter,
    deadlocksEliminated,
    indexesAdded: input.indexesAdded,
    benchmarkDurationMs: input.benchmarkDurationMs,
    withinBenchmarkSla,
    tuningScorePct,
    planDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
