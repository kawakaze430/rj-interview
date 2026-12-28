import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const OPEN_WEIGHT_STRATEGY_FEATURE_ID = "R04-F79" as const;
export const OPEN_WEIGHT_STRATEGY_EVENT_TYPE =
  "com.vitatalent.r04.open_weight_ai_model_research_gpu_strategy.v1" as const;
export const OPEN_WEIGHT_STRATEGY_EVENT_SOURCE =
  "/api/v2/rj_interview/open-weight-ai-model-research-gpu-strategy" as const;
export const OPEN_WEIGHT_STRATEGY_TABLE_NAME =
  "rj_interview_open_weight_model_strategy_f79" as const;

export const PERMISSIVE_OSI_LICENSES = ["APACHE_2_0", "MIT"] as const;
export const RESTRICTED_LICENSES = [
  "LLAMA_4_EU_RESTRICTED",
  "QWEN_MAAS_RESTRICTED",
  "GEMMA_CUSTOM_TOU",
] as const;

export const DELEGATED_MODALITIES = [
  "ASR_STT->R10",
  "TTS_VOICE->R02",
  "MEDIA_TRANSPORT->R27",
] as const;

export const DeploymentTierSchema = z.enum([
  "LOW_COST_L4",
  "BALANCED_L40S",
  "HIGH_ACCURACY_H100",
]);

export const FineTuningMethodSchema = z.enum(["QLORA", "DPO", "GRPO", "NONE"]);

export const ModelLicenseSchema = z.enum([
  "APACHE_2_0",
  "MIT",
  "LLAMA_4_EU_RESTRICTED",
  "QWEN_MAAS_RESTRICTED",
  "GEMMA_CUSTOM_TOU",
]);

export const ModelRoleSchema = z.enum([
  "DIALOGUE_SLM",
  "RUBRIC_REASONING",
  "CODE_EVAL",
  "SAFETY_GUARD",
]);

export const CandidateModelSchema = z.object({
  modelId: z.string().trim().min(1).max(160),
  license: ModelLicenseSchema,
  vramGbRequired: z.number().min(1).max(1024),
  estimatedCostPer1mTokUsd: z.number().min(0).max(50),
  role: ModelRoleSchema,
});

export const CreateOpenWeightStrategySchema = z.object({
  strategyName: z.string().trim().min(2).max(160),
  deploymentTier: DeploymentTierSchema,
  availableVramGb: z.number().min(4).max(2048),
  monthlyTokensMillions: z.number().min(0.1).max(10000),
  fineTuningMethod: FineTuningMethodSchema,
  candidateModels: z.array(CandidateModelSchema).min(1).max(20),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateOpenWeightStrategySchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteOpenWeightStrategySchema = z.object({
  id: z.string().uuid(),
});

export type DeploymentTier = z.infer<typeof DeploymentTierSchema>;
export type FineTuningMethod = z.infer<typeof FineTuningMethodSchema>;
export type ModelLicense = z.infer<typeof ModelLicenseSchema>;
export type ModelRole = z.infer<typeof ModelRoleSchema>;
export type CandidateModel = z.infer<typeof CandidateModelSchema>;
export type CreateOpenWeightStrategyInput = z.input<typeof CreateOpenWeightStrategySchema>;
export type CreateOpenWeightStrategyParsed = z.output<typeof CreateOpenWeightStrategySchema>;

export interface OpenWeightStrategyPayload {
  strategyName: string;
  deploymentTier: DeploymentTier;
  availableVramGb: number;
  monthlyTokensMillions: number;
  fineTuningMethod: FineTuningMethod;
  strategyMode: "OWN_GUARD_OSI_VERIFIED" | "OWN_GUARD_RESTRICTED_FALLBACK";
  approvedModels: CandidateModel[];
  blockedRestrictedModels: string[];
  licenseCompliancePassed: boolean;
  totalApprovedVramGb: number;
  fitsVramBudget: boolean;
  estimatedMonthlyComputeUsd: number;
  delegatedModalities: readonly string[];
  strategyDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type OpenWeightStrategyRow = CoreStateRow<OpenWeightStrategyPayload>;
