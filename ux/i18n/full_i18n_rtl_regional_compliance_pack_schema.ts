import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const I18N_FEATURE_ID = "R04-F33" as const;
export const I18N_EVENT_TYPE =
  "com.vitatalent.r04.full_i18n_rtl_regional_compliance_pack.v1" as const;
export const I18N_EVENT_SOURCE =
  "/api/v2/rj_interview/full-i18n-rtl-regional-compliance-pack" as const;
export const I18N_TABLE_NAME = "rj_interview_i18n_override_bundles_f33" as const;
export const I18N_BUNDLE_SIZE_SLA_BYTES = 15360;

export const SUPPORTED_LOCALES = [
  "en",
  "ar",
  "he",
  "hi",
  "es",
  "fr",
  "de",
  "ja",
  "zh",
  "fa",
  "ur",
] as const;

export const RTL_LOCALES = ["ar", "he", "fa", "ur"] as const;

export const LocaleSchema = z.enum(SUPPORTED_LOCALES);
export const TextDirectionSchema = z.enum(["ltr", "rtl"]);
export const ComplianceFrameworkSchema = z.enum([
  "GDPR",
  "DPDP",
  "CCPA",
  "PIPEDA",
  "LGPD",
]);
export const BundleModeSchema = z.enum(["ACTIVE_OVERRIDE", "DEFAULT_EN_FALLBACK"]);

export const IcuMessagesSchema = z
  .record(z.string().trim().min(1).max(160), z.string().max(4000))
  .refine((record) => Object.keys(record).length > 0, {
    message: "At least one message entry is required.",
  });

export const CreateI18nComplianceBundleSchema = z.object({
  locale: LocaleSchema,
  messages: IcuMessagesSchema,
  complianceFrameworks: z.array(ComplianceFrameworkSchema).min(1).max(5).default(["GDPR"]),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateI18nComplianceBundleSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  messages: IcuMessagesSchema.optional(),
  complianceFrameworks: z.array(ComplianceFrameworkSchema).min(1).max(5).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteI18nComplianceBundleSchema = z.object({
  id: z.string().uuid(),
});

export type SupportedLocale = z.infer<typeof LocaleSchema>;
export type TextDirection = z.infer<typeof TextDirectionSchema>;
export type ComplianceFramework = z.infer<typeof ComplianceFrameworkSchema>;
export type BundleMode = z.infer<typeof BundleModeSchema>;
export type CreateI18nComplianceBundleInput = z.input<typeof CreateI18nComplianceBundleSchema>;
export type CreateI18nComplianceBundleParsed = z.output<typeof CreateI18nComplianceBundleSchema>;

export interface I18nComplianceFallbackMetadata {
  fallbackLocale: "en";
  fallbackReason: string;
}

export interface I18nCompliancePayload {
  locale: SupportedLocale;
  textDirection: TextDirection;
  bundleMode: BundleMode;
  messageCount: number;
  messages: Record<string, string>;
  extractedPlaceholders: Record<string, string[]>;
  uniquePlaceholderCount: number;
  bundleDigestSha256: string;
  gzippedBytes: number;
  bundleSizeSlaBytes: number;
  withinBundleSizeSla: boolean;
  complianceFrameworks: ComplianceFramework[];
  degradedMode: boolean;
  fallback: I18nComplianceFallbackMetadata | null;
  reviewerNotes: string | null;
}

export type I18nComplianceRow = CoreStateRow<I18nCompliancePayload>;
