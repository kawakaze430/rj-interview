import { z } from "zod";

export const SCORECARD_CAPABILITIES = [
  "score:compute",
  "rubric:read",
  "feedback:emit",
  "audit:hash",
] as const;

export const ScorecardCapabilitySchema = z.enum(SCORECARD_CAPABILITIES);
export type ScorecardCapability = z.infer<typeof ScorecardCapabilitySchema>;

export const REVIEWER_DECISIONS = [
  "ADVANCE",
  "HOLD",
  "DECLINE",
  "CALIBRATE",
] as const;

export const ReviewerDecisionSchema = z.enum(REVIEWER_DECISIONS);
export type ReviewerDecision = z.infer<typeof ReviewerDecisionSchema>;

export const HIRE_BANDS = ["STRONG_YES", "YES", "MIXED", "NO"] as const;

export const HireBandSchema = z.enum(HIRE_BANDS);
export type HireBand = z.infer<typeof HireBandSchema>;

export const ScorecardDimensionSchema = z.strictObject({
  key: z.string().trim().min(1).max(64),
  evidenceRef: z.string().trim().min(1).max(200).optional(),
  label: z.string().trim().min(1).max(160),
  score: z.number().finite().min(0).max(100),
  weight: z.number().finite().min(0).max(1),
});

export type ScorecardDimension = z.infer<typeof ScorecardDimensionSchema>;

export const CreateReadinessScorecardSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  candidateRef: z.string().trim().min(1).max(160),
  roleTarget: z.string().trim().min(1).max(160),
  abiVersion: z.literal("1.0.0").default("1.0.0"),
  dimensions: z.array(ScorecardDimensionSchema).min(1).max(20),
  capabilities: z
    .array(ScorecardCapabilitySchema)
    .default(["score:compute", "audit:hash"]),
  cpuQuotaMs: z.number().int().min(1).max(5000).default(250),
  memoryQuotaMb: z.number().int().min(16).max(1024).default(128),
  simulateDegraded: z.boolean().optional(),
});

export type CreateReadinessScorecardInput = z.infer<
  typeof CreateReadinessScorecardSchema
>;

export const UpdateReadinessScorecardSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  dimensions: z.array(ScorecardDimensionSchema).min(1).max(20).optional(),
  reviewerDecision: ReviewerDecisionSchema.optional(),
  reviewerNotes: z.string().trim().max(2000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export type UpdateReadinessScorecardInput = z.infer<
  typeof UpdateReadinessScorecardSchema
>;

export const DeleteReadinessScorecardSchema = z.strictObject({
  id: z.string().uuid(),
});

export type DeleteReadinessScorecardInput = z.infer<
  typeof DeleteReadinessScorecardSchema
>;

export interface IsolateExecutionMeta {
  abiVersion: string;
  capabilities: ScorecardCapability[];
  cpuQuotaMs: number;
  memoryQuotaMb: number;
  coldStartMs: number;
  cpuUsedMs: number;
  execution: "worker" | "restricted";
  memoryUsedMb: number;
  quotaEnforced: true;
  abiDigest: string;
}

export interface DimensionContribution {
  evidenceRef?: string;
  key: string;
  label: string;
  score: number;
  weight: number;
  normalizedWeight: number;
  weightedScore: number;
}

export interface ReadinessScorecardPayload {
  candidateRef: string;
  roleTarget: string;
  abiVersion: string;
  dimensions: ScorecardDimension[];
  dimensionBreakdown: DimensionContribution[];
  weightedReadinessScore: number;
  hireBand: HireBand;
  reviewerDecision: ReviewerDecision | null;
  reviewerNotes: string | null;
  isolate: IsolateExecutionMeta;
  degradedMode: boolean;
  fallbackReason: string | null;
  evaluatedAt: string;
}
