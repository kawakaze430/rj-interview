import {
  computeHmacSha256Hex,
  computeSha256Hex,
  encryptAes256Gcm,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ZERO_TRAINING_VAULT_FEATURE_ID,
  ZERO_TRAINING_VAULT_TABLE_NAME,
  type CreateZeroTrainingVaultParsed,
  type PromptCategory,
  type ZeroTrainingAuditManifest,
  type ZeroTrainingVaultPayload,
} from "./sovereign_zero_training_prompt_audit_vault_schema";

export function createZeroTrainingVaultSupabaseRepository(): CoreStateRepository<ZeroTrainingVaultPayload> {
  return createSupabaseStateRepository<ZeroTrainingVaultPayload>(ZERO_TRAINING_VAULT_TABLE_NAME);
}

export function evaluateZdrMetrics(calls: CreateZeroTrainingVaultParsed["llmCalls"]): {
  totalCallsCount: number;
  zdrCertifiedCallsCount: number;
  blockedNonZdrCallsCount: number;
  trainingLeaksCount: 0;
  zdrCompliancePct: number;
  totalTokensCount: number;
  blockedCallIds: string[];
  providerBreakdown: Record<string, { certified: number; blocked: number; tokens: number }>;
  categoryBreakdown: Record<PromptCategory, number>;
} {
  let zdrCertifiedCallsCount = 0;
  let blockedNonZdrCallsCount = 0;
  let totalTokensCount = 0;
  const blockedCallIds: string[] = [];
  const providerBreakdown: Record<string, { certified: number; blocked: number; tokens: number }> =
    {};
  const categoryBreakdown: Record<PromptCategory, number> = {
    AUDIO: 0,
    CODE: 0,
    TRANSCRIPT: 0,
    RUBRIC: 0,
  };

  for (const call of calls) {
    totalTokensCount += call.tokenCount;
    categoryBreakdown[call.promptCategory] += 1;

    const existingProvider = providerBreakdown[call.providerId] ?? {
      certified: 0,
      blocked: 0,
      tokens: 0,
    };
    existingProvider.tokens += call.tokenCount;

    if (call.zeroDataRetentionCertified) {
      zdrCertifiedCallsCount += 1;
      existingProvider.certified += 1;
    } else {
      blockedNonZdrCallsCount += 1;
      existingProvider.blocked += 1;
      blockedCallIds.push(call.callId);
    }

    providerBreakdown[call.providerId] = existingProvider;
  }

  const totalCallsCount = calls.length;
  const zdrCompliancePct = Number(((zdrCertifiedCallsCount / totalCallsCount) * 100).toFixed(2));

  return {
    totalCallsCount,
    zdrCertifiedCallsCount,
    blockedNonZdrCallsCount,
    trainingLeaksCount: 0,
    zdrCompliancePct,
    totalTokensCount,
    blockedCallIds,
    providerBreakdown,
    categoryBreakdown,
  };
}

export function computeTrustPacketSignature(
  trustPacket: Record<string, unknown>,
  tenantId: string,
): { trustPacketDigestSha256: string; trustPacketSignatureHex: string } {
  const trustPacketDigestSha256 = computeSha256Hex(trustPacket);
  const signingSecret = process.env.ZERO_TRAINING_VAULT_SIGNING_SECRET ?? tenantId;
  const trustPacketSignatureHex = computeHmacSha256Hex(trustPacket, signingSecret);
  return { trustPacketDigestSha256, trustPacketSignatureHex };
}

export function buildZeroTrainingVaultPayload(
  input: CreateZeroTrainingVaultParsed,
  tenantId: string,
  baseDegradedMode: boolean,
): ZeroTrainingVaultPayload {
  const metrics = evaluateZdrMetrics(input.llmCalls);
  const degradedMode = baseDegradedMode || metrics.blockedNonZdrCallsCount > 0;
  const trustBadgeEligible =
    metrics.blockedNonZdrCallsCount === 0 && input.retentionWindowHours === 0 && !degradedMode;

  const manifest: ZeroTrainingAuditManifest = {
    tenantId,
    organizationName: input.organizationName,
    worksCouncilRegion: input.worksCouncilRegion,
    retentionWindowHours: input.retentionWindowHours,
    totalCallsCount: metrics.totalCallsCount,
    zdrCertifiedCallsCount: metrics.zdrCertifiedCallsCount,
    blockedNonZdrCallsCount: metrics.blockedNonZdrCallsCount,
    trainingLeaksCount: 0,
    zdrCompliancePct: metrics.zdrCompliancePct,
    totalTokensCount: metrics.totalTokensCount,
    blockedCallIds: metrics.blockedCallIds,
    providerBreakdown: metrics.providerBreakdown,
    categoryBreakdown: metrics.categoryBreakdown,
    recordedAt: new Date().toISOString(),
  };

  // Encrypt audit manifest with AES-256-GCM; plaintext vaultPassphrase is never stored.
  const encryptedAuditEnvelope = encryptAes256Gcm(
    JSON.stringify(manifest),
    input.vaultPassphrase,
    `${tenantId}:${input.organizationName}`,
  );

  const trustPacket = {
    featureId: ZERO_TRAINING_VAULT_FEATURE_ID,
    tenantId,
    organizationName: input.organizationName,
    worksCouncilRegion: input.worksCouncilRegion,
    retentionWindowHours: input.retentionWindowHours,
    totalCallsCount: metrics.totalCallsCount,
    zdrCertifiedCallsCount: metrics.zdrCertifiedCallsCount,
    blockedNonZdrCallsCount: metrics.blockedNonZdrCallsCount,
    trainingLeaksCount: 0,
    zdrCompliancePct: metrics.zdrCompliancePct,
    trustBadgeEligible,
    degradedMode,
    encryptedEnvelopeCiphertextDigest: computeSha256Hex(encryptedAuditEnvelope.ciphertext),
  };

  const { trustPacketDigestSha256, trustPacketSignatureHex } = computeTrustPacketSignature(
    trustPacket,
    tenantId,
  );

  return {
    organizationName: input.organizationName,
    worksCouncilRegion: input.worksCouncilRegion,
    retentionWindowHours: input.retentionWindowHours,
    vaultMode: degradedMode ? "STRICT_ZDR_BLOCK_FALLBACK" : "SOVEREIGN_ZDR_VERIFIED",
    totalCallsCount: metrics.totalCallsCount,
    zdrCertifiedCallsCount: metrics.zdrCertifiedCallsCount,
    blockedNonZdrCallsCount: metrics.blockedNonZdrCallsCount,
    trainingLeaksCount: 0,
    zdrCompliancePct: metrics.zdrCompliancePct,
    totalTokensCount: metrics.totalTokensCount,
    trustBadgeEligible,
    encryptedAuditEnvelope,
    trustPacketDigestSha256,
    trustPacketSignatureHex,
    degradedMode,
    reviewerNotes: null,
  };
}
