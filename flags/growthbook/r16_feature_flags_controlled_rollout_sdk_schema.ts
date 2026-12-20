import { z } from "zod";
import type {
  CloudEventEnvelope,
  CoreStateRow,
} from "../../core/shared/production_kernel";
import type { CoreStateTableName } from "../../core/shared/supabase_state_repository";

export const FEATURE_ID = "R04-F25" as const;

export const EVENT_TYPE =
  "com.vitatalent.r04.r16_feature_flags_controlled_rollout_sdk.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/rj_interview/r16-feature-flags-controlled-rollout-sdk" as const;

export const STATE_TABLE_NAME: CoreStateTableName =
  "rj_interview_experiment_assignments_f25";

export const EVAL_SLA_MS = 2 as const;

export const FlagEnvironmentSchema = z.enum([
  "production",
  "staging",
  "development",
]);

export type FlagEnvironment = z.infer<typeof FlagEnvironmentSchema>;

export const FlagAttributeValueSchema = z.union([
  z.string().max(256),
  z.number().finite(),
  z.boolean(),
]);

export type FlagAttributeValue = z.infer<typeof FlagAttributeValueSchema>;

export const FlagVariantSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "Variant key must be alphanumeric with ._-"),
  weight: z.number().finite().min(0).max(10_000),
});

export type FlagVariant = z.infer<typeof FlagVariantSchema>;

export const AssignmentReasonSchema = z.enum([
  "kill_switch_override",
  "degraded_safe_fallback",
  "rollout_bucket_match",
  "rollout_holdout",
]);

export type AssignmentReason = z.infer<typeof AssignmentReasonSchema>;

export const CreateFeatureFlagEvaluationSchema = z.object({
  flagKey: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9._:-]+$/, "flagKey contains unsupported characters"),
  subjectKey: z.string().trim().min(1).max(128),
  rolloutPercentage: z.number().finite().min(0).max(100).default(100),
  controlVariant: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/)
    .default("control"),
  variants: z.array(FlagVariantSchema).min(1).max(16).optional(),
  killSwitch: z.boolean().default(false),
  simulateDegraded: z.boolean().default(false),
  environment: FlagEnvironmentSchema.default("production"),
  attributes: z.record(z.string(), FlagAttributeValueSchema).default({}),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export type CreateFeatureFlagEvaluationInput = z.infer<
  typeof CreateFeatureFlagEvaluationSchema
>;

export const UpdateFeatureFlagAssignmentSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  rolloutPercentage: z.number().finite().min(0).max(100).optional(),
  controlVariant: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/)
    .optional(),
  variants: z.array(FlagVariantSchema).min(1).max(16).optional(),
  killSwitch: z.boolean().optional(),
  simulateDegraded: z.boolean().optional(),
  environment: FlagEnvironmentSchema.optional(),
  attributes: z.record(z.string(), FlagAttributeValueSchema).optional(),
});

export type UpdateFeatureFlagAssignmentInput = z.infer<
  typeof UpdateFeatureFlagAssignmentSchema
>;

export const GetFeatureFlagQuerySchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  flagKey: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type GetFeatureFlagQueryInput = z.infer<typeof GetFeatureFlagQuerySchema>;

export const DeleteFeatureFlagQuerySchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export type DeleteFeatureFlagQueryInput = z.infer<
  typeof DeleteFeatureFlagQuerySchema
>;

export interface FeatureFlagEvaluationResult {
  flagKey: string;
  subjectKey: string;
  assignedVariant: string;
  controlVariant: string;
  enabled: boolean;
  killSwitch: boolean;
  degraded: boolean;
  rolloutPercentage: number;
  rolloutBasisPoints: number;
  bucketBasisPoints: number;
  bucketDigestHex: string;
  assignmentReason: AssignmentReason;
  evaluationMs: number;
  withinEvalSla: boolean;
}

export interface FeatureFlagAssignmentPayload {
  featureId: typeof FEATURE_ID;
  flagKey: string;
  subjectKey: string;
  environment: FlagEnvironment;
  rolloutPercentage: number;
  rolloutBasisPoints: number;
  bucketBasisPoints: number;
  bucketDigestHex: string;
  controlVariant: string;
  variants: FlagVariant[];
  assignedVariant: string;
  enabled: boolean;
  killSwitch: boolean;
  degraded: boolean;
  assignmentReason: AssignmentReason;
  evaluationMs: number;
  withinEvalSla: boolean;
  attributes: Record<string, FlagAttributeValue>;
  evaluatedAt: string;
}

export interface FeatureFlagOperationResponse {
  record: CoreStateRow<FeatureFlagAssignmentPayload>;
  evaluation: FeatureFlagEvaluationResult;
  replayed: boolean;
  degraded: boolean;
  cloudEvent: CloudEventEnvelope<FeatureFlagAssignmentPayload>;
  usageUnitsConsumed: number;
  rateLimitRemaining: number;
}

export interface FeatureFlagListResponse {
  items: CoreStateRow<FeatureFlagAssignmentPayload>[];
  count: number;
  totalConsumedUnits: number;
  rateLimitRemaining: number;
}

export interface FeatureFlagSingleResponse {
  item: CoreStateRow<FeatureFlagAssignmentPayload>;
  totalConsumedUnits: number;
  rateLimitRemaining: number;
}

export interface FeatureFlagDeleteEventData {
  featureId: typeof FEATURE_ID;
  deletedId: string;
  actorId: string;
  deletedAt: string;
}

export interface FeatureFlagDeleteResponse {
  deleted: true;
  id: string;
  cloudEvent: CloudEventEnvelope<FeatureFlagDeleteEventData>;
  rateLimitRemaining: number;
}
