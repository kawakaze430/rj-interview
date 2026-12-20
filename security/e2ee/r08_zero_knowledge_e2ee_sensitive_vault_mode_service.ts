import crypto from "node:crypto";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import {
  buildVaultAuditPayload,
  computeVaultChecksum,
  createVaultSupabaseRepository,
} from "./r08_zero_knowledge_e2ee_sensitive_vault_mode_adapter";
import {
  CreateVaultEntrySchema,
  DeleteVaultEntrySchema,
  E2EE_EVENT_SOURCE,
  E2EE_EVENT_TYPE,
  E2EE_FEATURE_ID,
  UpdateVaultEntrySchema,
  type VaultAuditPayload,
  type VaultAuditRow,
} from "./r08_zero_knowledge_e2ee_sensitive_vault_mode_schema";

export interface VaultContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface VaultServiceDeps {
  repository?: CoreStateRepository<VaultAuditPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class ZeroKnowledgeVaultService {
  readonly feature_id = E2EE_FEATURE_ID;
  readonly event_type = E2EE_EVENT_TYPE;

  private readonly repository: CoreStateRepository<VaultAuditPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: VaultServiceDeps = {}) {
    this.repository = deps.repository ?? createVaultSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for E2EE vault operations.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: VaultAuditRow,
    action: "SEALED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: E2EE_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        sensitivity: row.payload_json.sensitivity,
        keyCommitmentSha256: row.payload_json.envelope.keyCommitmentSha256,
        accessRevoked: row.payload_json.accessRevoked,
        version: row.version,
      },
    });
  }

  async seal(ctx: VaultContext, rawInput: unknown): Promise<{
    data: VaultAuditRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateVaultEntrySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid E2EE vault payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    if (!parsed.data.keyPassphrase || parsed.data.keyPassphrase.length < 16) {
      throw new DomainError(
        "VAULT_PASSPHRASE_TOO_SHORT",
        "A keyPassphrase of at least 16 characters is required to seal a vault entry.",
        400,
      );
    }

    const normalizedPrincipals = [...new Set([ctx.actorId, ...parsed.data.allowedPrincipals])].sort();
    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            vaultLabel: parsed.data.vaultLabel,
            sensitivity: parsed.data.sensitivity,
            plaintextPayload: parsed.data.plaintextPayload,
            allowedPrincipals: normalizedPrincipals,
          });

    const existing = await this.repository.findByIdempotencyKey(ctx.tenantId, idempotencyKey);
    if (existing) {
      return { data: existing, event: this.makeEvent(existing, "REPLAYED"), replayed: true };
    }

    const degraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildVaultAuditPayload(parsed.data, ctx.actorId, degraded);
    const id = crypto.randomUUID();
    const auditChecksum = computeVaultChecksum(id, ctx.tenantId, ctx.actorId, status, payload);

    const row = await this.repository.insert({
      id,
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      idempotency_key: idempotencyKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: this.feature_id,
      resource_id: row.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "SEALED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<VaultAuditRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<VaultAuditRow> {
    const parsed = DeleteVaultEntrySchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid vault entry ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Vault entry '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: VaultContext, rawInput: unknown): Promise<{
    data: VaultAuditRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateVaultEntrySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid vault update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Vault entry '${parsed.data.id}' not found.`, 404);
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    if (
      existing.payload_json.allowedPrincipals.length > 0 &&
      !existing.payload_json.allowedPrincipals.includes(ctx.actorId) &&
      existing.actor_id !== ctx.actorId
    ) {
      throw new DomainError(
        "VAULT_ACCESS_DENIED",
        "Actor is not authorized to update this vault entry.",
        403,
      );
    }

    if (existing.payload_json.accessRevoked && parsed.data.revokeAccess !== false) {
      throw new DomainError(
        "VAULT_ACCESS_REVOKED",
        "Vault entry access has been revoked and cannot be updated without explicit re-authorization.",
        403,
      );
    }

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const updatedPayload: VaultAuditPayload = {
      ...existing.payload_json,
      allowedPrincipals: parsed.data.allowedPrincipals
        ? [...new Set(parsed.data.allowedPrincipals)].sort()
        : existing.payload_json.allowedPrincipals,
      accessRevoked:
        parsed.data.revokeAccess !== undefined
          ? parsed.data.revokeAccess
          : existing.payload_json.accessRevoked,
      degradedMode: nextDegraded,
      reviewerNotes:
        parsed.data.reviewerNotes !== undefined
          ? parsed.data.reviewerNotes
          : existing.payload_json.reviewerNotes,
    };

    const auditChecksum = computeVaultChecksum(
      existing.id,
      ctx.tenantId,
      ctx.actorId,
      nextStatus,
      updatedPayload,
    );

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: existing.id,
      expectedVersion: parsed.data.expectedVersion,
      status: nextStatus,
      payload_json: updatedPayload,
      audit_checksum: auditChecksum,
    });
    if (!updated) {
      throw new DomainError("VERSION_CONFLICT", "Concurrent update conflict.", 409);
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: this.feature_id,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: updated, event: this.makeEvent(updated, "UPDATED") };
  }

  async remove(tenantId: string, id: string): Promise<{ deleted: true; id: string }> {
    const parsed = DeleteVaultEntrySchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid vault entry ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Vault entry '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
