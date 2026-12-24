import zlib from "node:zlib";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  I18N_BUNDLE_SIZE_SLA_BYTES,
  I18N_TABLE_NAME,
  RTL_LOCALES,
  type CreateI18nComplianceBundleParsed,
  type I18nCompliancePayload,
  type SupportedLocale,
  type TextDirection,
} from "./full_i18n_rtl_regional_compliance_pack_schema";

const RTL_LOCALE_SET = new Set<string>(RTL_LOCALES);
const ICU_PLACEHOLDER_PATTERN = /\{([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*,[^}]*)?\}/g;

export function createI18nComplianceSupabaseRepository(): CoreStateRepository<I18nCompliancePayload> {
  return createSupabaseStateRepository<I18nCompliancePayload>(I18N_TABLE_NAME);
}

export function detectTextDirection(locale: SupportedLocale): TextDirection {
  return RTL_LOCALE_SET.has(locale) ? "rtl" : "ltr";
}

export function extractIcuPlaceholders(messages: Record<string, string>): {
  extractedPlaceholders: Record<string, string[]>;
  uniquePlaceholderCount: number;
} {
  const extractedPlaceholders: Record<string, string[]> = {};
  const allUnique = new Set<string>();

  for (const key of Object.keys(messages).sort()) {
    const value = messages[key];
    const keyTokens = new Set<string>();
    const regex = new RegExp(ICU_PLACEHOLDER_PATTERN.source, "g");
    let match: RegExpExecArray | null = regex.exec(value);
    while (match !== null) {
      const token = match[1];
      keyTokens.add(token);
      allUnique.add(token);
      match = regex.exec(value);
    }
    if (keyTokens.size > 0) {
      extractedPlaceholders[key] = Array.from(keyTokens).sort();
    }
  }

  return {
    extractedPlaceholders,
    uniquePlaceholderCount: allUnique.size,
  };
}

export function computeBundleMetrics(
  locale: SupportedLocale,
  messages: Record<string, string>,
): {
  messageCount: number;
  extractedPlaceholders: Record<string, string[]>;
  uniquePlaceholderCount: number;
  bundleDigestSha256: string;
  gzippedBytes: number;
  withinBundleSizeSla: boolean;
} {
  const sortedMessages: Record<string, string> = {};
  const sortedKeys = Object.keys(messages).sort();
  for (const key of sortedKeys) {
    sortedMessages[key] = messages[key];
  }

  const { extractedPlaceholders, uniquePlaceholderCount } =
    extractIcuPlaceholders(sortedMessages);
  const bundleDigestSha256 = computeSha256Hex({
    locale,
    messages: sortedMessages,
  });
  const gzippedBytes = zlib.gzipSync(Buffer.from(JSON.stringify(messages), "utf8")).byteLength;

  return {
    messageCount: sortedKeys.length,
    extractedPlaceholders,
    uniquePlaceholderCount,
    bundleDigestSha256,
    gzippedBytes,
    withinBundleSizeSla: gzippedBytes < I18N_BUNDLE_SIZE_SLA_BYTES,
  };
}

export function buildI18nCompliancePayload(
  input: CreateI18nComplianceBundleParsed,
  degradedMode: boolean,
  fallbackReason: string | null = null,
): I18nCompliancePayload {
  const textDirection = detectTextDirection(input.locale);
  const metrics = computeBundleMetrics(input.locale, input.messages);
  const uniqueFrameworks = Array.from(new Set(input.complianceFrameworks));

  return {
    locale: input.locale,
    textDirection,
    bundleMode: degradedMode ? "DEFAULT_EN_FALLBACK" : "ACTIVE_OVERRIDE",
    messageCount: metrics.messageCount,
    messages: input.messages,
    extractedPlaceholders: metrics.extractedPlaceholders,
    uniquePlaceholderCount: metrics.uniquePlaceholderCount,
    bundleDigestSha256: metrics.bundleDigestSha256,
    gzippedBytes: metrics.gzippedBytes,
    bundleSizeSlaBytes: I18N_BUNDLE_SIZE_SLA_BYTES,
    withinBundleSizeSla: metrics.withinBundleSizeSla,
    complianceFrameworks: uniqueFrameworks,
    degradedMode,
    fallback: degradedMode
      ? {
          fallbackLocale: "en",
          fallbackReason: fallbackReason ?? "DEGRADED_CIRCUIT_FALLBACK",
        }
      : null,
    reviewerNotes: null,
  };
}
