import { z } from "zod";
import { LIVE_RUBRIC_SCHEMA_VERSION } from "./live_rubric_star_scoring_contract";
import type {
  CloudEventEnvelope,
  CoreStateRow,
} from "../shared/production_kernel";

export const RubricCriterionSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(200),
  weight: z.number().finite().positive().max(100),
  description: z.string().trim().max(1000).optional(),
});

export const CreateRubricEvaluationSchema = z.object({
  schemaVersion: z.literal(LIVE_RUBRIC_SCHEMA_VERSION).optional(),
  sessionId: z.string().trim().min(1).max(128),
  candidateResponse: z.string().trim().min(1).max(32000),
  roleLevel: z.string().trim().min(1).max(64),
  rubricCriteria: z.array(RubricCriterionSchema).min(1).max(32),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
  simulateDegraded: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(4000).optional(),
});

export const UpdateRubricEvaluationSchema = z.object({
  schemaVersion: z.literal(LIVE_RUBRIC_SCHEMA_VERSION).optional(),
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  candidateResponse: z.string().trim().min(1).max(32000).optional(),
  rubricCriteria: z.array(RubricCriterionSchema).min(1).max(32).optional(),
  reviewerNotes: z.string().trim().max(4000).optional(),
});

export const DeleteRubricEvaluationSchema = z.object({
  schemaVersion: z.literal(LIVE_RUBRIC_SCHEMA_VERSION).optional(),
  id: z.string().uuid(),
});

export type RubricCriterionInput = z.infer<typeof RubricCriterionSchema>;
export type CreateRubricEvaluationInput = z.infer<
  typeof CreateRubricEvaluationSchema
>;
export type UpdateRubricEvaluationInput = z.infer<
  typeof UpdateRubricEvaluationSchema
>;
export type DeleteRubricEvaluationInput = z.infer<
  typeof DeleteRubricEvaluationSchema
>;

export type RecommendationBand =
  | "STRONG_HIRE"
  | "HIRE"
  | "LEAN_HIRE"
  | "NO_HIRE";

export interface STARScoreBreakdown {
  situation: number;
  task: number;
  action: number;
  result: number;
}

export interface CriterionScore {
  criterionId: string;
  name: string;
  weight: number;
  normalizedWeight: number;
  score: number;
  weightedContribution: number;
  matchedSignals: string[];
  rationale: string;
}

export interface BackpressureChunkMetadata {
  chunkCount: number;
  chunkSizeChars: number;
  totalChars: number;
  wordCount: number;
  backpressureApplied: boolean;
}

export interface RubricEvaluationPayload {
  sessionId: string;
  roleLevel: string;
  candidateResponse: string;
  rubricCriteria: RubricCriterionInput[];
  reviewerNotes: string | null;
  starBreakdown: STARScoreBreakdown;
  starCompositeScore: number;
  criterionScores: CriterionScore[];
  weightedRubricScore: number;
  overallScore: number;
  recommendationBand: RecommendationBand;
  inputFingerprint: string;
  createRequestFingerprint?: string;
  degradedMode: boolean;
  scoringEngine: "deterministic-primary-v1" | "deterministic-fallback-v1";
  backpressure: BackpressureChunkMetadata;
  evaluatedAt: string;
  latencyMs: number;
}

export interface RubricEvaluationEventData {
  evaluationId: string;
  sessionId: string;
  roleLevel: string;
  overallScore: number;
  starCompositeScore: number;
  weightedRubricScore: number;
  recommendationBand: RecommendationBand;
  degradedMode: boolean;
  replayed: boolean;
  version: number;
}

export interface RubricEvaluationResult {
  row: CoreStateRow<RubricEvaluationPayload>;
  replayed: boolean;
  degradedMode: boolean;
  cloudEvent: CloudEventEnvelope<RubricEvaluationEventData>;
}
