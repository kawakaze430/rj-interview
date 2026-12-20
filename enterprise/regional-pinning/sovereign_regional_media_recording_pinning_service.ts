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
  assertRegionalPinningSovereignty,
  buildRegionalPinningPayload,
  computePinningPolicyDigestSha256,
  createRegionalPinningSupabaseRepository,
} from "./sovereign_regional_media_recording_pinning_adapter";
import {
  CreateRegionalPinningSchema,
  DeleteRegionalPinningSchema,
  REGIONAL_PINNING_EVENT_SOURCE,
  REGIONAL_PINNING_EVENT_TYPE,
  REGIONAL_PINNING_FEATURE_ID,
  UpdateRegionalPinningSchema,
  type RegionalPinningPayload,
  type RegionalPinningRow,
} from "./sovereign_regional_media_recording_pinning_schema";

export interface RegionalPinningContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface RegionalPinningServiceDeps {
  repository?: CoreStateRepository<RegionalPinningPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class RegionalPinningService {
  readonly feature_id = REGIONAL_PINNING_FEATURE_ID;
  readonly event_type = REGIONAL_PINNING_EVENT_TYPE;

  private readonly repository: CoreStateRepository<RegionalPinningPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: RegionalPinningServiceDeps = {}) {
    this.repository = deps.repository ?? createRegionalPinningSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for sovereign regional media-recording pinning.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: RegionalPinningRow,
    action: "PINNED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: REGIONAL_PINNING_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        orgPolicyKey: row.payload_json.orgPolicyKey,
        pinnedRegion: row.payload_json.pinnedRegion,
        complianceRegime: row.payload_json.complianceRegime,
        pinningMode: row.payload_json.pinningMode,
        pinningPolicyDigestSha256: row.payload_json.pinningPolicyDigestSha256,
        version: row.version,
      },
    });
  }

  async provision(ctx: RegionalPinningContext, rawInput: unknown): Promise<{
    data: RegionalPinningRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateRegionalPinningSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid sovereign regional media-recording pinning payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    assertRegionalPinningSovereignty({
      orgPolicyKey: parsed.data.orgPolicyKey,
      pinnedRegion: parsed.data.pinnedRegion,
      turnRelayRegion: parsed.data.turnRelayRegion,
      s3BucketRegion: parsed.data.s3BucketRegion,
      postgresReplicaRegion: parsed.data.postgresReplicaRegion,
      crossBorderReplicationEnabled: parsed.data.crossBorderReplicationEnabled,
      complianceRegime: parsed.data.complianceRegime,
    });

    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            input: parsed.data,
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
    const payload = buildRegionalPinningPayload(parsed.data, ctx.tenantId, degraded);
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

    return { data: row, event: this.makeEvent(row, "PINNED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<RegionalPinningRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<RegionalPinningRow> {
    const parsed = DeleteRegionalPinningSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid regional pinning policy ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Regional pinning policy '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: RegionalPinningContext, rawInput: unknown): Promise<{
    data: RegionalPinningRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateRegionalPinningSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid sovereign regional media-recording pinning update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Regional pinning policy '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const nextPolicyFields = {
      orgPolicyKey: existing.payload_json.orgPolicyKey,
      pinnedRegion: parsed.data.pinnedRegion ?? existing.payload_json.pinnedRegion,
      turnRelayRegion: parsed.data.turnRelayRegion ?? existing.payload_json.turnRelayRegion,
      s3BucketRegion: parsed.data.s3BucketRegion ?? existing.payload_json.s3BucketRegion,
      postgresReplicaRegion:
        parsed.data.postgresReplicaRegion ?? existing.payload_json.postgresReplicaRegion,
      crossBorderReplicationEnabled:
        parsed.data.crossBorderReplicationEnabled ??
        existing.payload_json.crossBorderReplicationEnabled,
      complianceRegime: parsed.data.complianceRegime ?? existing.payload_json.complianceRegime,
    };

    assertRegionalPinningSovereignty(nextPolicyFields);

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";

    const updatedPayload: RegionalPinningPayload = {
      ...nextPolicyFields,
      pinningMode: nextDegraded
        ? "LOCAL_STORE_ONLY_FALLBACK"
        : "SOVEREIGN_MULTI_SERVICE_PINNED",
      zeroCrossBorderBytesEnforced: true,
      allEndpointsPinnedToRegion: true,
      pinningPolicyDigestSha256: computePinningPolicyDigestSha256(
        ctx.tenantId,
        nextPolicyFields,
      ),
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
    const parsed = DeleteRegionalPinningSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid regional pinning policy ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Regional pinning policy '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
