import { z } from "zod";

export const StarDimensionSchema = z.enum([
  "SITUATION",
  "TASK",
  "ACTION",
  "RESULT",
]);

export type StarDimension = z.infer<typeof StarDimensionSchema>;

export const CreateBehavioralProbingSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  sessionId: z.string().trim().min(1).max(128),
  candidateAnswer: z.string().trim().min(10).max(16000),
  competency: z.string().trim().min(1).max(128),
  candidateSignals: z.array(z.string().trim().min(1).max(256)).max(64),
  maxFollowUps: z.number().int().min(1).max(10).default(3),
  accessBitmapTags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateBehavioralProbingSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  candidateFollowUpAnswer: z.string().trim().min(1).max(16000).optional(),
  reviewerNotes: z.string().trim().max(4000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteBehavioralProbingSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  id: z.string().uuid(),
});

export type CreateBehavioralProbingInput = z.infer<
  typeof CreateBehavioralProbingSchema
>;

export type UpdateBehavioralProbingInput = z.infer<
  typeof UpdateBehavioralProbingSchema
>;

export type DeleteBehavioralProbingInput = z.infer<
  typeof DeleteBehavioralProbingSchema
>;

export interface RankedProbeQuestion {
  probeId: string;
  competency: string;
  targetDimension: StarDimension;
  question: string;
  rationale: string;
  lexicalRank: number;
  starGapRank: number;
  semanticRank: number;
  rrfScore: number;
  accessTags: string[];
}

export interface QueryPlanMetrics {
  totalBankSize: number;
  postPredicateCount: number;
  predicatePushdownRatio: number;
  estimatedCostUnits: number;
  memoryBoundBytes: number;
  rrfConstantK: number;
  activeAccessBitmap: string[];
}

export interface StarCoverageSnapshot {
  situation: number;
  task: number;
  action: number;
  result: number;
  missingDimensions: StarDimension[];
}

export interface BehavioralProbePlan {
  planId: string;
  competency: string;
  starCoverage: StarCoverageSnapshot;
  rankedProbes: RankedProbeQuestion[];
  queryPlan: QueryPlanMetrics;
  degradedMode: boolean;
  fallbackReason: string | null;
}

export interface ProbingFollowUpEntry {
  round: number;
  candidateFollowUpAnswer: string | null;
  reviewerNotes: string | null;
  recordedAt: string;
}

export interface BehavioralProbingPayload {
  featureId: "R04-F06";
  sessionId: string;
  competency: string;
  candidateAnswer: string;
  candidateSignals: string[];
  maxFollowUps: number;
  accessBitmapTags: string[];
  plan: BehavioralProbePlan;
  followUpHistory: ProbingFollowUpEntry[];
  reviewerNotes: string | null;
  degradedMode: boolean;
  fallbackReason: string | null;
}
