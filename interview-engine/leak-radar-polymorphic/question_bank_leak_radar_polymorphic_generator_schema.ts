import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const LEAK_RADAR_FEATURE_ID = "R04-F49" as const;
export const LEAK_RADAR_EVENT_TYPE =
  "com.vitatalent.r04.question_bank_leak_radar_polymorphic_generator.v1" as const;
export const LEAK_RADAR_EVENT_SOURCE =
  "/api/v2/rj_interview/question-bank-leak-radar-polymorphic-generator" as const;
export const LEAK_RADAR_TABLE_NAME = "rj_interview_leak_radar_variants_f49" as const;
export const IRT_DRIFT_TOLERANCE = 0.05;
export const LEAK_CRITICAL_THRESHOLD = 0.85;
export const LEAK_ELEVATED_THRESHOLD = 0.6;

export const TargetDomainSchema = z.enum([
  "FINTECH",
  "HEALTHCARE",
  "LOGISTICS",
  "DEVTOOLS",
  "TELECOM",
]);

export const LeakExposureLevelSchema = z.enum(["LOW", "ELEVATED", "CRITICAL"]);

export const GeneratorModeSchema = z.enum([
  "POLYMORPHIC_LLM_VERIFIED",
  "QUARANTINE_STATIC_POOL_FALLBACK",
]);

export const PolymorphicVariantSpecSchema = z.object({
  variantCode: z.string().trim().min(1).max(120),
  variantIrtDifficulty: z.number().finite().min(-3).max(3),
  referenceSolutionPassed: z.boolean(),
  edgeCaseTestsPassed: z.boolean(),
});

export const CreateLeakRadarPolymorphicSchema = z.object({
  sourceQuestionId: z.string().trim().min(1).max(128),
  sourcePromptHash: z.string().trim().min(1).max(128).optional(),
  sourceIrtDifficulty: z.number().finite().min(-3).max(3).default(0.5),
  leakSimilarityScore: z.number().finite().min(0).max(1),
  detectedLeakSources: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  targetDomain: TargetDomainSchema.default("FINTECH"),
  variants: z.array(PolymorphicVariantSpecSchema).min(1).max(20),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateLeakRadarPolymorphicSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  leakSimilarityScore: z.number().finite().min(0).max(1).optional(),
  detectedLeakSources: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  targetDomain: TargetDomainSchema.optional(),
  variants: z.array(PolymorphicVariantSpecSchema).min(1).max(20).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteLeakRadarPolymorphicSchema = z.object({
  id: z.string().uuid(),
});

export type TargetDomain = z.infer<typeof TargetDomainSchema>;
export type LeakExposureLevel = z.infer<typeof LeakExposureLevelSchema>;
export type GeneratorMode = z.infer<typeof GeneratorModeSchema>;
export type PolymorphicVariantSpec = z.infer<typeof PolymorphicVariantSpecSchema>;
export type CreateLeakRadarPolymorphicInput = z.input<typeof CreateLeakRadarPolymorphicSchema>;
export type CreateLeakRadarPolymorphicParsed = z.output<typeof CreateLeakRadarPolymorphicSchema>;

export interface LeakRadarPolymorphicPayload {
  sourceQuestionId: string;
  sourcePromptHash: string | null;
  sourceIrtDifficulty: number;
  leakSimilarityScore: number;
  leakExposureLevel: LeakExposureLevel;
  quarantineRecommended: boolean;
  detectedLeakSources: string[];
  targetDomain: TargetDomain;
  generatorMode: GeneratorMode;
  variants: PolymorphicVariantSpec[];
  variantsTotal: number;
  verifiedVariantsCount: number;
  allVariantsVerified: boolean;
  maxIrtDrift: number;
  irtDriftWithinTolerance: boolean;
  polymorphicManifestDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type LeakRadarPolymorphicRow = CoreStateRow<LeakRadarPolymorphicPayload>;
