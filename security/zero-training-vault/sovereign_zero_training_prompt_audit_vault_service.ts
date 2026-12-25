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
  buildZeroTrainingVaultPayload,
  computeTrustPacketSignature,
  createZeroTrainingVaultSupabaseRepository,
} from "./sovereign_zero_training_prompt_audit_vault_adapter";
import {
  CreateZeroTrainingVaultSchema,
  DeleteZeroTrainingVaultSchema,
  UpdateZeroTrainingVaultSchema,
  ZERO_TRAINING_VAULT_EVENT_SOURCE,
  ZERO_TRAINING_VAULT_EVENT_TYPE,
  ZERO_TRAINING_VAULT_FEATURE_ID,
  type ZeroTrainingVaultPayload,
  type ZeroTrainingVaultRow,
} from "./sovereign_zero_training_prompt_audit_vault_schema";

export interface ZeroTrainingVaultContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface ZeroTrainingVaultListOptions {
  status?: CoreExecutionStatus;
  search?: string;
}

export interface ZeroTrainingVaultServiceDeps {
  repository?: CoreStateRepository<ZeroTrainingVaultPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class ZeroTrainingVaultService {
  readonly feature_id = ZERO_TRAINING_VAULT_FEATURE_ID;
  readonly event_type = ZERO_TRAINING_VAULT_EVENT_TYPE;

  private readonly repository: CoreStateRepository<ZeroTrainingVaultPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: ZeroTrainingVaultServiceDeps = {}) {
    this.repository = deps.repository ?? createZeroTrainingVaultSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for zero-training prompt & audit vault.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: ZeroTrainingVaultRow,
    action: "SEALED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: ZERO_TRAINING_VAULT_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        organizationName: row.payload_json.organizationName,
        worksCouncilRegion: row.payload_json.worksCouncilRegion,
        vaultMode: row.payload_json.vaultMode,
        zdrCertifiedCallsCount: row.payload_json.zdrCertifiedCallsCount,
        blockedNonZdrCallsCount: row.payload_json.blockedNonZdrCallsCount,
        trainingLeaksCount: row.payload_json.trainingLeaksCount,
        zdrCompliancePct: row.payload_json.zdrCompliancePct,
        trustBadgeEligible: row.payload_json.trustBadgeEligible,
        version: row.version,
      },
    });
  }

  async seal(ctx: ZeroTrainingVaultContext, rawInput: unknown): Promise<{
    data: ZeroTrainingVaultRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateZeroTrainingVaultSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid zero-training vault request payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            organizationName: parsed.data.organizationName,
            worksCouncilRegion: parsed.data.worksCouncilRegion,
            retentionWindowHours: parsed.data.retentionWindowHours,
            callIds: parsed.data.llmCalls.map((call) => call.callId),
          });

    const existing = await this.repository.findByIdempotencyKey(ctx.tenantId, idempotencyKey);
    if (existing) {
      return { data: existing, event: this.makeEvent(existing, "REPLAYED"), replayed: true };
    }

    const baseDegraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!baseDegraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const payload = buildZeroTrainingVaultPayload(parsed.data, ctx.tenantId, baseDegraded);
    const status: CoreExecutionStatus = payload.degradedMode ? "DEGRADED" : "COMPLETED";
    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      idempotencyKey,
      status,
      payload,
    });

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

  async list(
    tenantId: string,
    limit = 50,
    options?: ZeroTrainingVaultListOptions,
  ): Promise<ZeroTrainingVaultRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100), options);
  }

  async getById(tenantId: string, id: string): Promise<ZeroTrainingVaultRow> {
    const parsed = DeleteZeroTrainingVaultSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid zero-training vault record ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Zero-training vault record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: ZeroTrainingVaultContext, rawInput: unknown): Promise<{
    data: ZeroTrainingVaultRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateZeroTrainingVaultSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid zero-training vault update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Zero-training vault record '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const hasBlockedCalls = existing.payload_json.blockedNonZdrCallsCount > 0;
    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded || hasBlockedCalls
        : existing.payload_json.degradedMode || hasBlockedCalls;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const nextTrustBadgeEligible =
      !hasBlockedCalls && existing.payload_json.retentionWindowHours === 0 && !nextDegraded;

    const updatedTrustPacket = {
      featureId: this.feature_id,
      tenantId: ctx.tenantId,
      organizationName: existing.payload_json.organizationName,
      worksCouncilRegion: existing.payload_json.worksCouncilRegion,
      retentionWindowHours: existing.payload_json.retentionWindowHours,
      totalCallsCount: existing.payload_json.totalCallsCount,
      zdrCertifiedCallsCount: existing.payload_json.zdrCertifiedCallsCount,
      blockedNonZdrCallsCount: existing.payload_json.blockedNonZdrCallsCount,
      trainingLeaksCount: existing.payload_json.trainingLeaksCount,
      zdrCompliancePct: existing.payload_json.zdrCompliancePct,
      trustBadgeEligible: nextTrustBadgeEligible,
      degradedMode: nextDegraded,
      encryptedEnvelopeCiphertextDigest: computeSha256Hex(
        existing.payload_json.encryptedAuditEnvelope.ciphertext,
      ),
    };

    const { trustPacketDigestSha256, trustPacketSignatureHex } = computeTrustPacketSignature(
      updatedTrustPacket,
      ctx.tenantId,
    );

    const updatedPayload: ZeroTrainingVaultPayload = {
      ...existing.payload_json,
      vaultMode: nextDegraded ? "STRICT_ZDR_BLOCK_FALLBACK" : "SOVEREIGN_ZDR_VERIFIED",
      trustBadgeEligible: nextTrustBadgeEligible,
      trustPacketDigestSha256,
      trustPacketSignatureHex,
      degradedMode: nextDegraded,
      reviewerNotes:
        parsed.data.reviewerNotes !== undefined
          ? parsed.data.reviewerNotes
          : existing.payload_json.reviewerNotes,
    };

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: ctx.tenantId,
      version: parsed.data.expectedVersion + 1,
      status: nextStatus,
      payload: updatedPayload,
    });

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
    const parsed = DeleteZeroTrainingVaultSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid zero-training vault record ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Zero-training vault record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
