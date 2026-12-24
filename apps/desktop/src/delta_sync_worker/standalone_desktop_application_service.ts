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
} from "../../../../core/shared/production_kernel";
import {
  buildStandaloneDesktopSyncPayload,
  createStandaloneDesktopSyncSupabaseRepository,
  isWithinDesktopSla,
} from "./standalone_desktop_application_adapter";
import {
  CreateStandaloneDesktopSyncSchema,
  DeleteStandaloneDesktopSyncSchema,
  DESKTOP_EVENT_SOURCE,
  DESKTOP_EVENT_TYPE,
  DESKTOP_FEATURE_ID,
  UpdateStandaloneDesktopSyncSchema,
  type StandaloneDesktopSyncPayload,
  type StandaloneDesktopSyncRow,
} from "./standalone_desktop_application_schema";

export interface StandaloneDesktopContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface StandaloneDesktopServiceDeps {
  repository?: CoreStateRepository<StandaloneDesktopSyncPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class StandaloneDesktopApplicationService {
  readonly feature_id = DESKTOP_FEATURE_ID;
  readonly event_type = DESKTOP_EVENT_TYPE;

  private readonly repository: CoreStateRepository<StandaloneDesktopSyncPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: StandaloneDesktopServiceDeps = {}) {
    this.repository =
      deps.repository ?? createStandaloneDesktopSyncSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for standalone desktop sync.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: StandaloneDesktopSyncRow,
    action: "SYNCED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: DESKTOP_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        deviceId: row.payload_json.deviceId,
        osPlatform: row.payload_json.osPlatform,
        appVersion: row.payload_json.appVersion,
        nextSeq: row.payload_json.nextSeq,
        appliedOpsCount: row.payload_json.appliedOpsCount,
        conflictDiffsCount: row.payload_json.conflictDiffsCount,
        syncMode: row.payload_json.syncMode,
        ipcChannel: row.payload_json.ipcChannel,
        withinDesktopSla: row.payload_json.withinDesktopSla,
        syncManifestDigestSha256: row.payload_json.syncManifestDigestSha256,
        version: row.version,
      },
    });
  }

  async sync(
    ctx: StandaloneDesktopContext,
    rawInput: unknown,
  ): Promise<{
    data: StandaloneDesktopSyncRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateStandaloneDesktopSyncSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone desktop sync payload.",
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
            input: parsed.data,
          });

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      idempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        event: this.makeEvent(existing, "REPLAYED"),
        replayed: true,
      };
    }

    const degraded =
      Boolean(parsed.data.simulateDegraded) ||
      this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildStandaloneDesktopSyncPayload(
      parsed.data,
      ctx.tenantId,
      degraded,
    );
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
      units_consumed: Math.max(1, payload.appliedOpsCount),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "SYNCED"), replayed: false };
  }

  async list(
    tenantId: string,
    limit = 50,
  ): Promise<StandaloneDesktopSyncRow[]> {
    return this.repository.listByTenant(
      tenantId,
      Math.min(Math.max(1, limit), 100),
    );
  }

  async getById(
    tenantId: string,
    id: string,
  ): Promise<StandaloneDesktopSyncRow> {
    const parsed = DeleteStandaloneDesktopSyncSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone desktop sync ID.",
        400,
      );
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Standalone desktop sync record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(
    ctx: StandaloneDesktopContext,
    rawInput: unknown,
  ): Promise<{
    data: StandaloneDesktopSyncRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateStandaloneDesktopSyncSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone desktop sync update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(
      ctx.tenantId,
      parsed.data.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Standalone desktop sync record '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Optimistic lock version mismatch.",
        409,
        {
          expectedVersion: parsed.data.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded
      ? "DEGRADED"
      : "COMPLETED";
    const nextColdLaunchMs =
      parsed.data.coldLaunchMs ?? existing.payload_json.coldLaunchMs;
    const nextIdleRamMb =
      parsed.data.idleRamMb ?? existing.payload_json.idleRamMb;

    const updatedPayload: StandaloneDesktopSyncPayload = {
      ...existing.payload_json,
      appVersion: parsed.data.appVersion ?? existing.payload_json.appVersion,
      airGappedKioskMode:
        parsed.data.airGappedKioskMode ??
        existing.payload_json.airGappedKioskMode,
      sqlCipherEncrypted:
        parsed.data.sqlCipherEncrypted ??
        existing.payload_json.sqlCipherEncrypted,
      coldLaunchMs: nextColdLaunchMs,
      idleRamMb: nextIdleRamMb,
      withinDesktopSla: isWithinDesktopSla(nextColdLaunchMs, nextIdleRamMb),
      syncMode: nextDegraded
        ? "LOCAL_SQLCIPHER_AIRGAP_HOLD"
        : "DELTA_SYNC_ACTIVE",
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
      throw new DomainError(
        "VERSION_CONFLICT",
        "Concurrent update conflict.",
        409,
      );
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

  async remove(
    tenantId: string,
    id: string,
  ): Promise<{ deleted: true; id: string }> {
    const parsed = DeleteStandaloneDesktopSyncSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone desktop sync ID.",
        400,
      );
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Standalone desktop sync record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
