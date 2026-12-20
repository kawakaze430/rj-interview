import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const E2EE_FEATURE_ID = "R04-F18" as const;
export const E2EE_EVENT_TYPE =
  "com.vitatalent.r04.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1" as const;
export const E2EE_EVENT_SOURCE =
  "/api/v2/rj_interview/r08-zero-knowledge-e2ee-sensitive-vault-mode" as const;
export const E2EE_TABLE_NAME = "rj_interview_security_audit_ledger_f18" as const;
export const E2EE_REBAC_SLA_MS = 6;

export const VaultSensitivitySchema = z.enum(["CONFIDENTIAL", "RESTRICTED", "REGULATED"]);

export const CreateVaultEntrySchema = z.object({
  vaultLabel: z.string().trim().min(2).max(160),
  sensitivity: VaultSensitivitySchema.default("CONFIDENTIAL"),
  plaintextPayload: z.string().min(1).max(32_000),
  allowedPrincipals: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  keyPassphrase: z.string().min(16).max(256).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateVaultEntrySchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  allowedPrincipals: z.array(z.string().trim().min(1).max(120)).min(1).max(50).optional(),
  revokeAccess: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteVaultEntrySchema = z.object({
  id: z.string().uuid(),
});

export type VaultSensitivity = z.infer<typeof VaultSensitivitySchema>;
export type CreateVaultEntryInput = z.input<typeof CreateVaultEntrySchema>;
export type CreateVaultEntryParsed = z.output<typeof CreateVaultEntrySchema>;
export type UpdateVaultEntryInput = z.infer<typeof UpdateVaultEntrySchema>;

export interface EncryptedVaultEnvelope {
  algorithm: "aes-256-gcm";
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
  keyCommitmentSha256: string;
  kdf: "sha256-derived" | "ephemeral-random";
}

export interface VaultAuditPayload {
  vaultLabel: string;
  sensitivity: VaultSensitivity;
  allowedPrincipals: string[];
  envelope: EncryptedVaultEnvelope;
  rebacDecisionMs: number;
  withinRebacSla: boolean;
  accessRevoked: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type VaultAuditRow = CoreStateRow<VaultAuditPayload>;
