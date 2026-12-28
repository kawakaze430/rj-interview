import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  DELEGATED_MODALITIES,
  OPEN_WEIGHT_STRATEGY_FEATURE_ID,
  OPEN_WEIGHT_STRATEGY_TABLE_NAME,
  PERMISSIVE_OSI_LICENSES,
  type CandidateModel,
  type CreateOpenWeightStrategyParsed,
  type ModelLicense,
  type OpenWeightStrategyPayload,
} from "./open_weight_ai_model_research_gpu_strategy_schema";

const PERMISSIVE_LICENSE_SET: ReadonlySet<ModelLicense> = new Set<ModelLicense>(
  PERMISSIVE_OSI_LICENSES,
);

export function createOpenWeightStrategySupabaseRepository(): CoreStateRepository<OpenWeightStrategyPayload> {
  return createSupabaseStateRepository<OpenWeightStrategyPayload>(
    OPEN_WEIGHT_STRATEGY_TABLE_NAME,
  );
}

export function evaluateOwnGuardModels(
  candidateModels: CandidateModel[],
  availableVramGb: number,
  monthlyTokensMillions: number,
): {
  approvedModels: CandidateModel[];
  blockedRestrictedModels: string[];
  licenseCompliancePassed: boolean;
  totalApprovedVramGb: number;
  fitsVramBudget: boolean;
  estimatedMonthlyComputeUsd: number;
} {
  const approvedModels: CandidateModel[] = [];
  const blockedRestrictedModels: string[] = [];

  for (const model of candidateModels) {
    if (PERMISSIVE_LICENSE_SET.has(model.license)) {
      approvedModels.push(model);
    } else {
      blockedRestrictedModels.push(model.modelId);
    }
  }

  const licenseCompliancePassed = blockedRestrictedModels.length === 0;
  const totalApprovedVramGb = Number(
    approvedModels.reduce((sum, model) => sum + model.vramGbRequired, 0).toFixed(2),
  );
  const fitsVramBudget = totalApprovedVramGb <= availableVramGb;
  const divisor = Math.max(1, approvedModels.length);
  const estimatedMonthlyComputeUsd = Number(
    approvedModels
      .reduce(
        (sum, model) => sum + (model.estimatedCostPer1mTokUsd * monthlyTokensMillions) / divisor,
        0,
      )
      .toFixed(2),
  );

  return {
    approvedModels,
    blockedRestrictedModels,
    licenseCompliancePassed,
    totalApprovedVramGb,
    fitsVramBudget,
    estimatedMonthlyComputeUsd,
  };
}

export function computeStrategyDigestSha256(
  payloadCore: Record<string, unknown>,
): string {
  return computeSha256Hex(payloadCore);
}

export function buildOpenWeightStrategyPayload(
  input: CreateOpenWeightStrategyParsed,
  tenantId: string,
  baseDegradedMode: boolean,
): OpenWeightStrategyPayload {
  const evaluation = evaluateOwnGuardModels(
    input.candidateModels,
    input.availableVramGb,
    input.monthlyTokensMillions,
  );

  const degradedMode =
    baseDegradedMode || !evaluation.licenseCompliancePassed || !evaluation.fitsVramBudget;

  const delegatedModalities = [...DELEGATED_MODALITIES];

  const strategyDigestSha256 = computeStrategyDigestSha256({
    featureId: OPEN_WEIGHT_STRATEGY_FEATURE_ID,
    tenantId,
    strategyName: input.strategyName,
    deploymentTier: input.deploymentTier,
    availableVramGb: input.availableVramGb,
    monthlyTokensMillions: input.monthlyTokensMillions,
    fineTuningMethod: input.fineTuningMethod,
    approvedModelIds: evaluation.approvedModels.map((model) => model.modelId),
    blockedRestrictedModels: evaluation.blockedRestrictedModels,
    licenseCompliancePassed: evaluation.licenseCompliancePassed,
    totalApprovedVramGb: evaluation.totalApprovedVramGb,
    fitsVramBudget: evaluation.fitsVramBudget,
    estimatedMonthlyComputeUsd: evaluation.estimatedMonthlyComputeUsd,
    delegatedModalities,
    degradedMode,
  });

  return {
    strategyName: input.strategyName,
    deploymentTier: input.deploymentTier,
    availableVramGb: input.availableVramGb,
    monthlyTokensMillions: input.monthlyTokensMillions,
    fineTuningMethod: input.fineTuningMethod,
    strategyMode: degradedMode ? "OWN_GUARD_RESTRICTED_FALLBACK" : "OWN_GUARD_OSI_VERIFIED",
    approvedModels: evaluation.approvedModels,
    blockedRestrictedModels: evaluation.blockedRestrictedModels,
    licenseCompliancePassed: evaluation.licenseCompliancePassed,
    totalApprovedVramGb: evaluation.totalApprovedVramGb,
    fitsVramBudget: evaluation.fitsVramBudget,
    estimatedMonthlyComputeUsd: evaluation.estimatedMonthlyComputeUsd,
    delegatedModalities,
    strategyDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
