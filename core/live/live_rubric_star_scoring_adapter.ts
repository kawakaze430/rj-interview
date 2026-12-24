import {
  computeSha256Hex,
  DomainError,
  type CoreStateRow,
  type CoreStateRepository,
} from "../shared/production_kernel";
import { createSupabaseStateRepository } from "../shared/supabase_state_repository";
import type {
  BackpressureChunkMetadata,
  CreateRubricEvaluationInput,
  CriterionScore,
  RecommendationBand,
  RubricCriterionInput,
  RubricEvaluationPayload,
  STARScoreBreakdown,
} from "./live_rubric_star_scoring_schema";

export const LIVE_RUBRIC_TABLE_NAME = "rj_interview_core_f02_state_f02" as const;

const DEFAULT_CHUNK_SIZE_CHARS = 1200;
const BACKPRESSURE_THRESHOLD_CHARS = 3600;
const FALLBACK_WINDOW_CHARS = 2400;

const SITUATION_KEYWORDS = [
  "situation",
  "context",
  "background",
  "challenge",
  "problem",
  "incident",
  "outage",
  "bottleneck",
  "legacy",
  "team",
  "customer",
  "stakeholder",
  "quarter",
  "sprint",
  "production",
  "migration",
] as const;

const TASK_KEYWORDS = [
  "task",
  "goal",
  "objective",
  "target",
  "responsible",
  "assigned",
  "needed",
  "required",
  "deadline",
  "sla",
  "slo",
  "milestone",
  "mandate",
  "scope",
  "deliverable",
  "ownership",
] as const;

const ACTION_KEYWORDS = [
  "action",
  "built",
  "designed",
  "architected",
  "implemented",
  "refactored",
  "led",
  "coordinated",
  "negotiated",
  "automated",
  "migrated",
  "debugged",
  "profiled",
  "optimized",
  "mentored",
  "created",
  "deployed",
  "tested",
  "instrumented",
  "reviewed",
] as const;

const RESULT_KEYWORDS = [
  "result",
  "outcome",
  "impact",
  "reduced",
  "increased",
  "improved",
  "saved",
  "delivered",
  "launched",
  "achieved",
  "prevented",
  "eliminated",
  "revenue",
  "latency",
  "throughput",
  "reliability",
  "adoption",
  "uptime",
  "percent",
] as const;

const STOP_WORDS = new Set<string>([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "over",
  "under",
  "about",
  "your",
  "their",
  "have",
  "were",
  "been",
  "being",
  "also",
  "more",
  "most",
  "very",
  "some",
  "such",
  "than",
  "then",
  "when",
  "where",
  "which",
  "while",
]);

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100));
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function tokenizeLower(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9%+.-]+/)
    .filter((token) => token.length > 0);
}

function countQuantitativeSignals(text: string): number {
  const matches = text.match(/\b\d+(?:\.\d+)?(?:\s*(?:%|x|ms|s|sec|min|hr|hrs|k|m|b|gb|mb))?\b/gi);
  return matches ? matches.length : 0;
}

function resolveRoleCalibration(roleLevel: string): number {
  const normalized = roleLevel.trim().toLowerCase();
  if (
    normalized.includes("principal") ||
    normalized.includes("director") ||
    normalized.includes("executive") ||
    normalized.includes("vp") ||
    normalized.includes("l7") ||
    normalized.includes("l8")
  ) {
    return 4;
  }
  if (
    normalized.includes("staff") ||
    normalized.includes("senior") ||
    normalized.includes("lead") ||
    normalized.includes("manager") ||
    normalized.includes("l5") ||
    normalized.includes("l6")
  ) {
    return 2;
  }
  if (
    normalized.includes("intern") ||
    normalized.includes("junior") ||
    normalized.includes("entry") ||
    normalized.includes("l3")
  ) {
    return -3;
  }
  return 0;
}

function chunkTextWithBackpressure(text: string): {
  chunks: string[];
  metadata: BackpressureChunkMetadata;
} {
  const totalChars = text.length;
  const words = tokenizeLower(text);
  const backpressureApplied = totalChars > BACKPRESSURE_THRESHOLD_CHARS;
  const chunkSizeChars = backpressureApplied
    ? Math.min(2400, Math.ceil(totalChars / Math.min(16, Math.ceil(totalChars / DEFAULT_CHUNK_SIZE_CHARS))))
    : DEFAULT_CHUNK_SIZE_CHARS;

  const chunks: string[] = [];
  for (let offset = 0; offset < totalChars; offset += chunkSizeChars) {
    chunks.push(text.slice(offset, offset + chunkSizeChars));
  }
  if (chunks.length === 0) {
    chunks.push("");
  }

  return {
    chunks,
    metadata: {
      chunkCount: chunks.length,
      chunkSizeChars,
      totalChars,
      wordCount: words.length,
      backpressureApplied,
    },
  };
}

function scoreStarDimension(
  tokenSet: Set<string>,
  keywords: readonly string[],
  wordCount: number,
  quantCount: number,
  isResultDimension: boolean,
  roleOffset: number,
): number {
  let matched = 0;
  for (const kw of keywords) {
    if (tokenSet.has(kw)) {
      matched += 1;
    }
  }

  const coverageRatio = Math.min(1, matched / 4);
  const lengthFactor = Math.min(1, wordCount / 90);
  const quantBonus = isResultDimension ? Math.min(18, quantCount * 6) : Math.min(8, quantCount * 2);

  const raw = 34 + coverageRatio * 38 + lengthFactor * 16 + quantBonus - roleOffset;
  return clampScore(raw);
}

function classifyRecommendationBand(overallScore: number): RecommendationBand {
  if (overallScore >= 85) return "STRONG_HIRE";
  if (overallScore >= 70) return "HIRE";
  if (overallScore >= 55) return "LEAN_HIRE";
  return "NO_HIRE";
}

function evaluateCriteria(
  criteria: RubricCriterionInput[],
  tokenSet: Set<string>,
  starCompositeScore: number,
  quantCount: number,
  degradedMode: boolean,
): { criterionScores: CriterionScore[]; weightedRubricScore: number } {
  const totalWeight = criteria.reduce((sum, item) => sum + item.weight, 0);
  const safeTotalWeight = totalWeight > 0 ? totalWeight : criteria.length;

  let weightedSum = 0;
  const criterionScores: CriterionScore[] = criteria.map((criterion) => {
    const normalizedWeight = roundTwo(criterion.weight / safeTotalWeight);
    const referenceText = criterion.description
      ? `${criterion.name} ${criterion.description}`
      : criterion.name;
    const criterionTokens = tokenizeLower(referenceText).filter(
      (token) => token.length >= 3 && !STOP_WORDS.has(token),
    );

    const uniqueTokens = Array.from(new Set(criterionTokens));
    const matchedSignals: string[] = [];
    for (const token of uniqueTokens) {
      if (tokenSet.has(token)) {
        matchedSignals.push(token);
      }
    }

    const lexicalRatio =
      uniqueTokens.length > 0 ? matchedSignals.length / uniqueTokens.length : 0.5;
    const quantAdjustment = Math.min(10, quantCount * 2.5);
    const degradedDiscount = degradedMode ? 3 : 0;

    const score = clampScore(
      starCompositeScore * 0.62 +
        lexicalRatio * 34 +
        quantAdjustment -
        degradedDiscount,
    );
    const weightedContribution = roundTwo(score * normalizedWeight);
    weightedSum += score * (criterion.weight / safeTotalWeight);

    const rationale =
      matchedSignals.length > 0
        ? `Matched ${matchedSignals.length} rubric signal(s) (${matchedSignals.slice(0, 4).join(", ")}) with STAR composite ${starCompositeScore}.`
        : `Evaluated via structural STAR alignment (${starCompositeScore}) with no direct keyword overlap for "${criterion.name}".`;

    return {
      criterionId: criterion.id,
      name: criterion.name,
      weight: criterion.weight,
      normalizedWeight,
      score,
      weightedContribution,
      matchedSignals,
      rationale,
    };
  });

  return {
    criterionScores,
    weightedRubricScore: clampScore(weightedSum),
  };
}

export function computeRubricInputFingerprint(
  input: Pick<
    CreateRubricEvaluationInput,
    "sessionId" | "roleLevel" | "candidateResponse" | "rubricCriteria"
  >,
): string {
  return computeSha256Hex({
    sessionId: input.sessionId.trim(),
    roleLevel: input.roleLevel.trim().toLowerCase(),
    candidateResponse: input.candidateResponse.trim(),
    rubricCriteria: input.rubricCriteria.map((c) => ({
      id: c.id.trim(),
      name: c.name.trim(),
      weight: c.weight,
      description: c.description?.trim() ?? null,
    })),
  });
}

export interface LiveRubricRepository extends CoreStateRepository<RubricEvaluationPayload> {
  commitEvaluation?(
    state: Parameters<CoreStateRepository<RubricEvaluationPayload>["insert"]>[0],
    usage: { eventType: string; requestFingerprint: string },
  ): Promise<{ row: CoreStateRow<RubricEvaluationPayload>; replayed: boolean }>;
}

export function createLiveRubricSupabaseRepository(): LiveRubricRepository {
  const repository = createSupabaseStateRepository<RubricEvaluationPayload>(LIVE_RUBRIC_TABLE_NAME);
  return Object.assign(repository, {
    async commitEvaluation(
      state: Parameters<CoreStateRepository<RubricEvaluationPayload>["insert"]>[0],
      usage: { eventType: string; requestFingerprint: string },
    ) {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data, error } = await supabaseAdmin.rpc("rj_interview_core_insert_with_usage", {
        p_table_name: LIVE_RUBRIC_TABLE_NAME,
        p_state: state,
        p_units: 1,
        p_event_type: usage.eventType,
        p_request_fingerprint: usage.requestFingerprint,
      });
      if (error?.code === "P0409") {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "This key belongs to a different or unverifiable request.", 409);
      }
      if (error?.code === "PGRST202" || error?.code === "42883") {
        throw new DomainError("SCORING_STORAGE_UNAVAILABLE", "Atomic scoring storage is unavailable.", 503);
      }
      if (error || typeof data?.replayed !== "boolean" || !data.row?.id ||
          data.row.tenant_id !== state.tenant_id || data.row.actor_id !== state.actor_id ||
          data.row.idempotency_key !== state.idempotency_key) {
        throw new DomainError("DB_WRITE_FAILED", "Could not save the evaluation and usage together.", 500);
      }
      return { row: data.row as CoreStateRow<RubricEvaluationPayload>, replayed: data.replayed };
    },
  });
}

/**
 * Pure deterministic STAR + weighted rubric scoring engine.
 * Identical inputs produce 100% deterministic scores and SHA-256 input fingerprint cache keys.
 */
export function evaluateRubricDeterministic(
  input: CreateRubricEvaluationInput,
): RubricEvaluationPayload {
  const startedAt = Date.now();
  const inputFingerprint = computeRubricInputFingerprint(input);
  const { chunks, metadata } = chunkTextWithBackpressure(input.candidateResponse);

  const aggregatedTokens = new Set<string>();
  let totalQuantSignals = 0;

  for (const chunk of chunks) {
    for (const token of tokenizeLower(chunk)) {
      aggregatedTokens.add(token);
    }
    totalQuantSignals += countQuantitativeSignals(chunk);
  }

  const roleOffset = resolveRoleCalibration(input.roleLevel);
  const starBreakdown: STARScoreBreakdown = {
    situation: scoreStarDimension(
      aggregatedTokens,
      SITUATION_KEYWORDS,
      metadata.wordCount,
      totalQuantSignals,
      false,
      roleOffset,
    ),
    task: scoreStarDimension(
      aggregatedTokens,
      TASK_KEYWORDS,
      metadata.wordCount,
      totalQuantSignals,
      false,
      roleOffset,
    ),
    action: scoreStarDimension(
      aggregatedTokens,
      ACTION_KEYWORDS,
      metadata.wordCount,
      totalQuantSignals,
      false,
      roleOffset,
    ),
    result: scoreStarDimension(
      aggregatedTokens,
      RESULT_KEYWORDS,
      metadata.wordCount,
      totalQuantSignals,
      true,
      roleOffset,
    ),
  };

  const starCompositeScore = clampScore(
    starBreakdown.situation * 0.2 +
      starBreakdown.task * 0.2 +
      starBreakdown.action * 0.35 +
      starBreakdown.result * 0.25,
  );

  const { criterionScores, weightedRubricScore } = evaluateCriteria(
    input.rubricCriteria,
    aggregatedTokens,
    starCompositeScore,
    totalQuantSignals,
    false,
  );

  const overallScore = clampScore(
    weightedRubricScore * 0.65 + starCompositeScore * 0.35,
  );
  const recommendationBand = classifyRecommendationBand(overallScore);

  return {
    sessionId: input.sessionId,
    roleLevel: input.roleLevel,
    candidateResponse: input.candidateResponse,
    rubricCriteria: input.rubricCriteria,
    reviewerNotes: input.reviewerNotes ?? null,
    starBreakdown,
    starCompositeScore,
    criterionScores,
    weightedRubricScore,
    overallScore,
    recommendationBand,
    inputFingerprint,
    degradedMode: false,
    scoringEngine: "deterministic-primary-v1",
    backpressure: metadata,
    evaluatedAt: new Date().toISOString(),
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}

/**
 * Fast (<500ms) deterministic fallback scorer used when the per-tenant circuit breaker
 * or degraded pool triggers. Marks degradedMode: true.
 */
export function evaluateRubricFallback(
  input: CreateRubricEvaluationInput,
): RubricEvaluationPayload {
  const startedAt = Date.now();
  const inputFingerprint = computeRubricInputFingerprint(input);
  const boundedSample = input.candidateResponse.slice(0, FALLBACK_WINDOW_CHARS);
  const tokens = tokenizeLower(boundedSample);
  const tokenSet = new Set<string>(tokens);
  const quantCount = countQuantitativeSignals(boundedSample);
  const roleOffset = resolveRoleCalibration(input.roleLevel);

  const starBreakdown: STARScoreBreakdown = {
    situation: scoreStarDimension(
      tokenSet,
      SITUATION_KEYWORDS,
      tokens.length,
      quantCount,
      false,
      roleOffset + 2,
    ),
    task: scoreStarDimension(
      tokenSet,
      TASK_KEYWORDS,
      tokens.length,
      quantCount,
      false,
      roleOffset + 2,
    ),
    action: scoreStarDimension(
      tokenSet,
      ACTION_KEYWORDS,
      tokens.length,
      quantCount,
      false,
      roleOffset + 2,
    ),
    result: scoreStarDimension(
      tokenSet,
      RESULT_KEYWORDS,
      tokens.length,
      quantCount,
      true,
      roleOffset + 2,
    ),
  };

  const starCompositeScore = clampScore(
    starBreakdown.situation * 0.2 +
      starBreakdown.task * 0.2 +
      starBreakdown.action * 0.35 +
      starBreakdown.result * 0.25,
  );

  const { criterionScores, weightedRubricScore } = evaluateCriteria(
    input.rubricCriteria,
    tokenSet,
    starCompositeScore,
    quantCount,
    true,
  );

  const overallScore = clampScore(
    weightedRubricScore * 0.65 + starCompositeScore * 0.35,
  );
  const recommendationBand = classifyRecommendationBand(overallScore);

  return {
    sessionId: input.sessionId,
    roleLevel: input.roleLevel,
    candidateResponse: input.candidateResponse,
    rubricCriteria: input.rubricCriteria,
    reviewerNotes: input.reviewerNotes ?? null,
    starBreakdown,
    starCompositeScore,
    criterionScores,
    weightedRubricScore,
    overallScore,
    recommendationBand,
    inputFingerprint,
    degradedMode: true,
    scoringEngine: "deterministic-fallback-v1",
    backpressure: {
      chunkCount: 1,
      chunkSizeChars: FALLBACK_WINDOW_CHARS,
      totalChars: input.candidateResponse.length,
      wordCount: tokens.length,
      backpressureApplied: input.candidateResponse.length > FALLBACK_WINDOW_CHARS,
    },
    evaluatedAt: new Date().toISOString(),
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}
