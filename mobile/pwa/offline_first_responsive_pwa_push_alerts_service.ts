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
  buildOfflinePwaSyncPayload,
  createOfflinePwaSupabaseRepository,
} from "./offline_first_responsive_pwa_push_alerts_adapter";
import {
  CreateOfflinePwaSyncSchema,
  DeleteOfflinePwaSyncSchema,
  LIGHTHOUSE_PWA_SLA_MIN_SCORE,
  OFFLINE_PWA_EVENT_SOURCE,
  OFFLINE_PWA_EVENT_TYPE,
  OFFLINE_PWA_FEATURE_ID,
  UpdateOfflinePwaSyncSchema,
  type OfflinePwaSyncPayload,
  type OfflinePwaSyncRow,
  type PushDeliveryState,
} from "./offline_first_responsive_pwa_push_alerts_schema";

export interface OfflinePwaContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface OfflinePwaServiceDeps {
  repository?: CoreStateRepository<OfflinePwaSyncPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class OfflineFirstPwaService {
  readonly feature_id = OFFLINE_PWA_FEATURE_ID;
  readonly event_type = OFFLINE_PWA_EVENT_TYPE;

  private readonly repository: CoreStateRepository<OfflinePwaSyncPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: OfflinePwaServiceDeps = {}) {
    this.repository = deps.repository ?? createOfflinePwaSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for offline PWA sync.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: OfflinePwaSyncRow,
    action: "SYNCED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: OFFLINE_PWA_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        deviceId: row.payload_json.deviceId,
        storageEngine: row.payload_json.storageEngine,
        nextSyncSeq: row.payload_json.nextSyncSeq,
        appliedCount: row.payload_json.appliedCount,
        conflictsResolved: row.payload_json.conflictsResolved,
        syncMode: row.payload_json.syncMode,
        pushDeliveryState: row.payload_json.pushDeliveryState,
        withinLighthouseSla: row.payload_json.withinLighthouseSla,
        version: row.version,
      },
    });
  }

  async sync(ctx: OfflinePwaContext, rawInput: unknown): Promise<{
    data: OfflinePwaSyncRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateOfflinePwaSyncSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid offline PWA sync payload.", 400, {
        issues: parsed.error.issues,
      });
    }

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
    const payload = buildOfflinePwaSyncPayload(parsed.data, degraded);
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

    return { data: row, event: this.makeEvent(row, "SYNCED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<OfflinePwaSyncRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<OfflinePwaSyncRow> {
    const parsed = DeleteOfflinePwaSyncSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid sync cursor ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Sync cursor '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: OfflinePwaContext, rawInput: unknown): Promise<{
    data: OfflinePwaSyncRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateOfflinePwaSyncSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid offline PWA update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Sync cursor '${parsed.data.id}' not found.`, 404);
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const nextLighthouseScore =
      parsed.data.lighthousePwaScore !== undefined
        ? parsed.data.lighthousePwaScore
        : existing.payload_json.lighthousePwaScore;
    const nextLastSyncedSeq =
      parsed.data.lastSyncedSeq !== undefined
        ? parsed.data.lastSyncedSeq
        : existing.payload_json.lastSyncedSeq;
    const nextPushDeliveryState: PushDeliveryState =
      parsed.data.pushDeliveryState ??
      (nextDegraded
        ? "DEFERRED"
        : existing.payload_json.pushEndpointHashSha256
          ? "QUEUED"
          : "SKIPPED");

    const updatedPayload: OfflinePwaSyncPayload = {
      ...existing.payload_json,
      lastSyncedSeq: nextLastSyncedSeq,
      nextSyncSeq: nextLastSyncedSeq + existing.payload_json.appliedCount,
      lighthousePwaScore: nextLighthouseScore,
      withinLighthouseSla: nextLighthouseScore >= LIGHTHOUSE_PWA_SLA_MIN_SCORE,
      syncMode: parsed.data.syncMode ?? (nextDegraded ? "LOCAL_QUEUE_DEFERRED" : "RECONCILED"),
      pushDeliveryState: nextPushDeliveryState,
      degradedMode: nextDegraded,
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
    const parsed = DeleteOfflinePwaSyncSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid sync cursor ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Sync cursor '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
