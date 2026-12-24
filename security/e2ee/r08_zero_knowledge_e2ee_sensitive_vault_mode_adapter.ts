import crypto from "node:crypto";
import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  E2EE_REBAC_SLA_MS,
  E2EE_TABLE_NAME,
  type CreateVaultEntryParsed,
  type EncryptedVaultEnvelope,
  type VaultAuditPayload,
} from "./r08_zero_knowledge_e2ee_sensitive_vault_mode_schema";

export function createVaultSupabaseRepository(): CoreStateRepository<VaultAuditPayload> {
  return createSupabaseStateRepository<VaultAuditPayload>(E2EE_TABLE_NAME);
}

/**
 * Encrypts sensitive vault payload with real AES-256-GCM.
 * Never stores plaintext or raw key material in the persisted envelope.
 * Fails closed when passphrase is missing or shorter than 16 characters.
 */
export function sealVaultEnvelope(
  plaintext: string,
  passphrase?: string,
): EncryptedVaultEnvelope {
  if (!passphrase || passphrase.length < 16) {
    throw new DomainError(
      "VAULT_PASSPHRASE_TOO_SHORT",
      "A keyPassphrase of at least 16 characters is required to seal a vault envelope.",
      400,
    );
  }

  const key = crypto.createHash("sha256").update(passphrase, "utf8").digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const keyCommitmentSha256 = crypto
    .createHash("sha256")
    .update(key)
    .digest("hex");

  return {
    algorithm: "aes-256-gcm",
    ivBase64: iv.toString("base64"),
    authTagBase64: authTag.toString("base64"),
    ciphertextBase64: ciphertext.toString("base64"),
    keyCommitmentSha256,
    kdf: "sha256-derived",
  };
}

export function buildVaultAuditPayload(
  input: CreateVaultEntryParsed,
  actorId: string,
  degradedMode: boolean,
): VaultAuditPayload {
  const startedAt = performance.now();
  const normalizedPrincipals = [...new Set([actorId, ...input.allowedPrincipals])].sort();
  const envelope = sealVaultEnvelope(input.plaintextPayload, input.keyPassphrase);
  const rebacDecisionMs = Number((performance.now() - startedAt).toFixed(3));

  return {
    vaultLabel: input.vaultLabel,
    sensitivity: input.sensitivity,
    allowedPrincipals: normalizedPrincipals,
    envelope,
    rebacDecisionMs,
    withinRebacSla: rebacDecisionMs < E2EE_REBAC_SLA_MS,
    accessRevoked: false,
    degradedMode,
    reviewerNotes: null,
  };
}

export function computeVaultChecksum(
  id: string,
  tenantId: string,
  actorId: string,
  status: string,
  payload: VaultAuditPayload,
): string {
  return computeSha256Hex({ id, tenantId, actorId, status, payload });
}
