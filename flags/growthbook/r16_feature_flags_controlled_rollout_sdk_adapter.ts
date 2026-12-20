import crypto from "node:crypto";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import {
  EVAL_SLA_MS,
  type AssignmentReason,
  type FeatureFlagAssignmentPayload,
  type FeatureFlagEvaluationResult,
  type FlagVariant,
} from "./r16_feature_flags_controlled_rollout_sdk_schema";

export const DEFAULT_FLAG_VARIANTS: readonly FlagVariant[] = [
  { key: "control", weight: 50 },
  { key: "treatment", weight: 50 },
];

export interface StickyBucketComputation {
  bucketBasisPoints: number;
  variantHashInt: number;
  bucketDigestHex: string;
}

/**
 * Deterministic sticky bucketing using real SHA-256 over `tenantId:flagKey:subjectKey`.
 * Maps digest bytes uniformly into [0, 9999] basis points.
 */
export function computeStickyBucket(
  tenantId: string,
  flagKey: string,
  subjectKey: string,
): StickyBucketComputation {
  const compositeKey = `${tenantId}:${flagKey}:${subjectKey}`;
  const digest = crypto.createHash("sha256").update(compositeKey, "utf8").digest();
  const bucketBasisPoints = digest.readUInt32BE(0) % 10_000;
  const variantHashInt = digest.readUInt32BE(4);
  return {
    bucketBasisPoints,
    variantHashInt,
    bucketDigestHex: digest.toString("hex"),
  };
}

/**
 * Selects a sticky variant according to configured non-negative weights.
 */
export function selectWeightedVariant(
  variants: readonly FlagVariant[],
  variantHashInt: number,
  controlVariant: string,
): string {
  const activeVariants = variants.filter((variant) => variant.weight > 0);
  if (activeVariants.length === 0) {
    return controlVariant;
  }

  const totalWeight = activeVariants.reduce(
    (sum, variant) => sum + variant.weight,
    0,
  );
  if (totalWeight <= 0) {
    return controlVariant;
  }

  const normalizedPosition = (variantHashInt % 100_000) / 100_000;
  const target = normalizedPosition * totalWeight;

  let cumulative = 0;
  for (const variant of activeVariants) {
    cumulative += variant.weight;
    if (target < cumulative) {
      return variant.key;
    }
  }

  return activeVariants[activeVariants.length - 1].key;
}

export function resolveNormalizedVariants(
  variants: readonly FlagVariant[] | undefined,
  controlVariant: string,
): FlagVariant[] {
  if (variants && variants.length > 0) {
    return variants.map((variant) => ({
      key: variant.key,
      weight: variant.weight,
    }));
  }
  return DEFAULT_FLAG_VARIANTS.map((variant) =>
    variant.key === "control"
      ? { key: controlVariant, weight: variant.weight }
      : { key: variant.key, weight: variant.weight },
  );
}

export interface EvaluateFeatureFlagParams {
  tenantId: string;
  flagKey: string;
  subjectKey: string;
  rolloutPercentage: number;
  controlVariant: string;
  variants?: readonly FlagVariant[];
  killSwitch: boolean;
  degradedMode: boolean;
}

/**
 * Evaluates a feature flag deterministically with kill-switch, degraded fallback,
 * rollout percentage gating, weighted sticky variant assignment, and sub-2ms SLA telemetry.
 */
export function evaluateFeatureFlag(
  params: EvaluateFeatureFlagParams,
): FeatureFlagEvaluationResult {
  const startNs = process.hrtime.bigint();

  const clampedRollout = Math.min(100, Math.max(0, params.rolloutPercentage));
  const rolloutBasisPoints = Math.round(clampedRollout * 100);
  const resolvedVariants = resolveNormalizedVariants(
    params.variants,
    params.controlVariant,
  );

  const { bucketBasisPoints, variantHashInt, bucketDigestHex } =
    computeStickyBucket(params.tenantId, params.flagKey, params.subjectKey);

  let assignedVariant = params.controlVariant;
  let enabled = false;
  let assignmentReason: AssignmentReason = "rollout_holdout";

  if (params.killSwitch) {
    assignedVariant = params.controlVariant;
    enabled = false;
    assignmentReason = "kill_switch_override";
  } else if (params.degradedMode) {
    assignedVariant = params.controlVariant;
    enabled = false;
    assignmentReason = "degraded_safe_fallback";
  } else if (bucketBasisPoints < rolloutBasisPoints) {
    assignedVariant = selectWeightedVariant(
      resolvedVariants,
      variantHashInt,
      params.controlVariant,
    );
    enabled = true;
    assignmentReason = "rollout_bucket_match";
  } else {
    assignedVariant = params.controlVariant;
    enabled = false;
    assignmentReason = "rollout_holdout";
  }

  const elapsedNs = process.hrtime.bigint() - startNs;
  const evaluationMs = Number((Number(elapsedNs) / 1_000_000).toFixed(4));
  const withinEvalSla = evaluationMs < EVAL_SLA_MS;

  return {
    flagKey: params.flagKey,
    subjectKey: params.subjectKey,
    assignedVariant,
    controlVariant: params.controlVariant,
    enabled,
    killSwitch: params.killSwitch,
    degraded: params.degradedMode,
    rolloutPercentage: clampedRollout,
    rolloutBasisPoints,
    bucketBasisPoints,
    bucketDigestHex,
    assignmentReason,
    evaluationMs,
    withinEvalSla,
  };
}

export function computeAssignmentChecksum(
  payload: FeatureFlagAssignmentPayload,
): string {
  return computeSha256Hex(payload);
}
