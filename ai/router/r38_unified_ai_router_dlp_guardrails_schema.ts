import { z } from "zod";

export const AiModelTierSchema = z.enum([
  "frontier_reasoning",
  "balanced_general",
  "fast_extraction",
  "local_deterministic",
]);

export const CreateAiRouteSchema = z.object({
  prompt: z.string().trim().min(4).max(8000),
  taskKind: z.enum([
    "interview_coach",
    "rubric_scoring",
    "resume_extraction",
    "code_review",
    "summarization",
  ]),
  maxCostPer1kTokensUsd: z.number().min(0).max(1).default(0.015),
  maxLatencyMs: z.number().int().min(10).max(30000).default(1200),
  minQualityScore: z.number().min(0).max(1).default(0.75),
  enforceDlpRedaction: z.boolean().default(true),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateAiRouteSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  maxCostPer1kTokensUsd: z.number().min(0).max(1).optional(),
  maxLatencyMs: z.number().int().min(10).max(30000).optional(),
  reviewerOverrideNote: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeleteAiRouteSchema = z.object({
  id: z.string().uuid(),
});

export type AiModelTier = z.infer<typeof AiModelTierSchema>;
export type CreateAiRouteInput = z.infer<typeof CreateAiRouteSchema>;
export type UpdateAiRouteInput = z.infer<typeof UpdateAiRouteSchema>;

export interface DlpFinding {
  category: "email" | "phone" | "ssn" | "api_key";
  count: number;
}

export interface ParetoCandidateScore {
  provider: string;
  model: string;
  tier: AiModelTier;
  costPer1kTokensUsd: number;
  expectedLatencyMs: number;
  qualityScore: number;
  paretoScore: number;
  feasible: boolean;
}

export interface AiRoutingTracePayload {
  taskKind: string;
  sanitizedPrompt: string;
  dlpFindings: DlpFinding[];
  dlpRedacted: boolean;
  selectedModel: ParetoCandidateScore;
  candidatesEvaluated: ParetoCandidateScore[];
  routerOverheadMs: number;
  reviewerOverrideNote?: string;
  degradedMode: boolean;
  fallbackReason?: string;
}
