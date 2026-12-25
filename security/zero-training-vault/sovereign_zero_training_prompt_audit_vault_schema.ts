import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const ZERO_TRAINING_VAULT_FEATURE_ID = "R04-F73" as const;
export const ZERO_TRAINING_VAULT_EVENT_TYPE =
  "com.vitatalent.r04.sovereign_zero_training_prompt_audit_vault.v1" as const;
export const ZERO_TRAINING_VAULT_EVENT_SOURCE =
  "/api/v2/rj_interview/sovereign-zero-training-prompt-audit-vault" as const;
export const ZERO_TRAINING_VAULT_TABLE_NAME = "rj_interview_zero_training_vault_f73" as const;

export const WorksCouncilRegionSchema = z.enum([
  "EU_WORKS_COUNCIL",
  "US_FINRA",
  "UK_FCA",
  "GLOBAL",
]);

export const PromptCategorySchema = z.enum(["AUDIO", "CODE", "TRANSCRIPT", "RUBRIC"]);

export const LlmCallSchema = z.object({
  callId: z.string().trim().min(1).max(128),
  providerId: z.string().trim().min(1).max(128),
  endpointUrl: z.string().trim().url().max(2048),
  zeroDataRetentionCertified: z.boolean(),
  promptCategory: PromptCategorySchema,
  tokenCount: z.number().int().min(0).max(10_000_000),
});

export const CreateZeroTrainingVaultSchema = z.object({
  organizationName: z.string().trim().min(2).max(160),
  worksCouncilRegion: WorksCouncilRegionSchema,
  // Passphrase used solely to derive the AES-256-GCM key via HKDF-SHA256; NEVER persisted.
  vaultPassphrase: z.string().min(16).max(256),
  retentionWindowHours: z.number().int().min(0).max(24).default(0),
  llmCalls: z.array(LlmCallSchema).min(1).max(200),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateZeroTrainingVaultSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteZeroTrainingVaultSchema = z.object({
  id: z.string().uuid(),
});

export type WorksCouncilRegion = z.infer<typeof WorksCouncilRegionSchema>;
export type PromptCategory = z.infer<typeof PromptCategorySchema>;
export type LlmCallEntry = z.infer<typeof LlmCallSchema>;
export type CreateZeroTrainingVaultInput = z.input<typeof CreateZeroTrainingVaultSchema>;
export type CreateZeroTrainingVaultParsed = z.output<typeof CreateZeroTrainingVaultSchema>;

export interface EncryptedAuditEnvelope {
  iv: string;
  tag: string;
  ciphertext: string;
  kdf?: "hkdf-sha256";
}

export interface ZeroTrainingAuditManifest {
  tenantId: string;
  organizationName: string;
  worksCouncilRegion: WorksCouncilRegion;
  retentionWindowHours: number;
  totalCallsCount: number;
  zdrCertifiedCallsCount: number;
  blockedNonZdrCallsCount: number;
  trainingLeaksCount: 0;
  zdrCompliancePct: number;
  totalTokensCount: number;
  blockedCallIds: string[];
  providerBreakdown: Record<string, { certified: number; blocked: number; tokens: number }>;
  categoryBreakdown: Record<PromptCategory, number>;
  recordedAt: string;
}

export interface ZeroTrainingVaultPayload {
  organizationName: string;
  worksCouncilRegion: WorksCouncilRegion;
  retentionWindowHours: number;
  vaultMode: "SOVEREIGN_ZDR_VERIFIED" | "STRICT_ZDR_BLOCK_FALLBACK";
  totalCallsCount: number;
  zdrCertifiedCallsCount: number;
  blockedNonZdrCallsCount: number;
  trainingLeaksCount: 0;
  zdrCompliancePct: number;
  totalTokensCount: number;
  trustBadgeEligible: boolean;
  encryptedAuditEnvelope: EncryptedAuditEnvelope;
  trustPacketDigestSha256: string;
  trustPacketSignatureHex: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type ZeroTrainingVaultRow = CoreStateRow<ZeroTrainingVaultPayload>;
