import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  IRT_DRIFT_TOLERANCE,
  LEAK_CRITICAL_THRESHOLD,
  LEAK_ELEVATED_THRESHOLD,
  LEAK_RADAR_TABLE_NAME,
  type CreateLeakRadarPolymorphicParsed,
  type LeakExposureLevel,
  type LeakRadarPolymorphicPayload,
  type PolymorphicVariantSpec,
  type TargetDomain,
} from "./question_bank_leak_radar_polymorphic_generator_schema";

export function createLeakRadarPolymorphicSupabaseRepository(): CoreStateRepository<LeakRadarPolymorphicPayload> {
  return createSupabaseStateRepository<LeakRadarPolymorphicPayload>(LEAK_RADAR_TABLE_NAME);
}

export interface EvaluatedPolymorphicVariants {
  leakExposureLevel: LeakExposureLevel;
  quarantineRecommended: boolean;
  variantsTotal: number;
  verifiedVariantsCount: number;
  allVariantsVerified: boolean;
  maxIrtDrift: number;
  irtDriftWithinTolerance: boolean;
}

export function classifyLeakExposure(leakSimilarityScore: number): {
  leakExposureLevel: LeakExposureLevel;
  quarantineRecommended: boolean;
} {
  if (leakSimilarityScore >= LEAK_CRITICAL_THRESHOLD) {
    return { leakExposureLevel: "CRITICAL", quarantineRecommended: true };
  }
  if (leakSimilarityScore >= LEAK_ELEVATED_THRESHOLD) {
    return { leakExposureLevel: "ELEVATED", quarantineRecommended: false };
  }
  return { leakExposureLevel: "LOW", quarantineRecommended: false };
}

export function evaluatePolymorphicVariants(
  sourceIrtDifficulty: number,
  leakSimilarityScore: number,
  variants: PolymorphicVariantSpec[],
): EvaluatedPolymorphicVariants {
  const { leakExposureLevel, quarantineRecommended } = classifyLeakExposure(leakSimilarityScore);
  const variantsTotal = variants.length;
  const verifiedVariantsCount = variants.filter(
    (v) => v.referenceSolutionPassed && v.edgeCaseTestsPassed,
  ).length;
  const allVariantsVerified = variants.every(
    (v) => v.referenceSolutionPassed && v.edgeCaseTestsPassed,
  );

  const drifts = variants.map((v) =>
    Number(Math.abs(v.variantIrtDifficulty - sourceIrtDifficulty).toFixed(6)),
  );
  const maxIrtDrift = drifts.length === 0 ? 0 : Math.max(...drifts);
  const irtDriftWithinTolerance = drifts.every((d) => d <= IRT_DRIFT_TOLERANCE);

  return {
    leakExposureLevel,
    quarantineRecommended,
    variantsTotal,
    verifiedVariantsCount,
    allVariantsVerified,
    maxIrtDrift,
    irtDriftWithinTolerance,
  };
}

export function assertAllVariantsVerified(variants: PolymorphicVariantSpec[]): void {
  const failed = variants.filter((v) => !v.referenceSolutionPassed || !v.edgeCaseTestsPassed);
  if (failed.length > 0) {
    throw new DomainError(
      "VARIANT_VERIFICATION_FAILED",
      "One or more polymorphic variants failed reference solution or edge-case verification.",
      400,
      {
        failedVariantCodes: failed.map((v) => v.variantCode),
      },
    );
  }
}

export function computePolymorphicManifestDigest(params: {
  tenantId: string;
  sourceQuestionId: string;
  sourcePromptHash: string | null;
  sourceIrtDifficulty: number;
  targetDomain: TargetDomain;
  variants: PolymorphicVariantSpec[];
}): string {
  return computeSha256Hex(params);
}

export function buildLeakRadarPolymorphicPayload(
  input: CreateLeakRadarPolymorphicParsed,
  tenantId: string,
  degradedMode: boolean,
): LeakRadarPolymorphicPayload {
  assertAllVariantsVerified(input.variants);

  const evaluated = evaluatePolymorphicVariants(
    input.sourceIrtDifficulty,
    input.leakSimilarityScore,
    input.variants,
  );

  const sourcePromptHash = input.sourcePromptHash ?? null;
  const polymorphicManifestDigestSha256 = computePolymorphicManifestDigest({
    tenantId,
    sourceQuestionId: input.sourceQuestionId,
    sourcePromptHash,
    sourceIrtDifficulty: input.sourceIrtDifficulty,
    targetDomain: input.targetDomain,
    variants: input.variants,
  });

  return {
    sourceQuestionId: input.sourceQuestionId,
    sourcePromptHash,
    sourceIrtDifficulty: input.sourceIrtDifficulty,
    leakSimilarityScore: input.leakSimilarityScore,
    leakExposureLevel: evaluated.leakExposureLevel,
    quarantineRecommended: evaluated.quarantineRecommended,
    detectedLeakSources: input.detectedLeakSources,
    targetDomain: input.targetDomain,
    generatorMode: degradedMode ? "QUARANTINE_STATIC_POOL_FALLBACK" : "POLYMORPHIC_LLM_VERIFIED",
    variants: input.variants,
    variantsTotal: evaluated.variantsTotal,
    verifiedVariantsCount: evaluated.verifiedVariantsCount,
    allVariantsVerified: evaluated.allVariantsVerified,
    maxIrtDrift: evaluated.maxIrtDrift,
    irtDriftWithinTolerance: evaluated.irtDriftWithinTolerance,
    polymorphicManifestDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
