import crypto from "node:crypto";
import type {
  CloudEventEnvelope,
  CoreExecutionStatus,
  CoreStateRepository,
  CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
} from "../../core/shared/production_kernel";
import {
  createTelemetrySupabaseRepository,
  evaluateTelemetryWindow,
} from "./r07_telemetry_error_usage_metering_hook_adapter";
import type {
  TelemetryWindowMetrics,
  TelemetryWindowPayload,
} from "./r07_telemetry_error_usage_metering_hook_schema";
import {
  CreateTelemetryWindowSchema,
  DeleteTelemetryWindowSchema,
  UpdateTelemetryWindowSchema,
} from "./r07_telemetry_error_usage_metering_hook_schema";

export const R07_TELEMETRY_FEATURE_ID = "R04-F11" as const;
export const R07_TELEMETRY_EVENT_TYPE =
  "com.vitatalent.r04.r07_telemetry_error_usage_metering_hook.v1" as const;
export const R07_TELEMETRY_EVENT_SOURCE =
  "/rj-interview/r04/f11/telemetry-metering" as const;

export interface TelemetryActorContext {
  tenantId: string;
  actorId: string;
}

export interface TelemetryEventData {
  id: string;
  featureId: typeof R07_TELEMETRY_FEATURE_ID;
  action: "ingested" | "replayed" | "updated";
  serviceName: string;
  status: CoreExecutionStatus;
  version: number;
  metrics: TelemetryWindowMetrics;
  anomalyAcknowledged: boolean;
}

export interface IngestTelemetryWindowResult {
  data: CoreStateRow<TelemetryWindowPayload>;
  event: CloudEventEnvelope<TelemetryEventData>;
  replayed: boolean;
}

export interface UpdateTelemetryWindowResult {
  data: CoreStateRow<TelemetryWindowPayload>;
  event: CloudEventEnvelope<TelemetryEventData>;
}

export interface DeleteTelemetryWindowResult {
  deleted: true;
  id: string;
}

export interface R07TelemetryMeteringServiceDeps {
  repository?: CoreStateRepository<TelemetryWindowPayload>;
  circuitBreaker?: TenantCircuitBreaker;
}

export class R07TelemetryMeteringService {
  readonly feature_id = R07_TELEMETRY_FEATURE_ID;
  readonly event_type = R07_TELEMETRY_EVENT_TYPE;

  private readonly repository: CoreStateRepository<TelemetryWindowPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;

  constructor(deps: R07TelemetryMeteringServiceDeps = {}) {
    this.repository = deps.repository ?? createTelemetrySupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
  }

  private createEvent(
    row: CoreStateRow<TelemetryWindowPayload>,
    action: "ingested" | "replayed" | "updated",
  ): CloudEventEnvelope<TelemetryEventData> {
    return buildCloudEvent<TelemetryEventData>({
      source: R07_TELEMETRY_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        id: row.id,
        featureId: this.feature_id,
        action,
        serviceName: row.payload_json.serviceName,
        status: row.status,
        version: row.version,
        metrics: row.payload_json.metrics,
        anomalyAcknowledged: row.payload_json.anomalyAcknowledged,
      },
    });
  }

  async ingestWindow(
    ctx: TelemetryActorContext,
    rawInput: unknown,
    idempotencyKey?: string,
  ): Promise<IngestTelemetryWindowResult> {
    const parsedResult = CreateTelemetryWindowSchema.safeParse(rawInput);
    if (!parsedResult.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid telemetry window payload.",
        400,
        { issues: parsedResult.error.issues },
      );
    }

    const input = parsedResult.data;
    const trimmedKey = idempotencyKey?.trim();
    const effectiveIdempotencyKey =
      trimmedKey && trimmedKey.length > 0
        ? trimmedKey
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            input,
          });

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      effectiveIdempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        event: this.createEvent(existing, "replayed"),
        replayed: true,
      };
    }

    const { metrics, retainedSpans } = evaluateTelemetryWindow(input);

    let status: CoreExecutionStatus = "COMPLETED";
    let degradedMode = false;
    let degradedReason: string | null = null;

    if (input.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
      status = "DEGRADED";
      degradedMode = true;
      degradedReason = "Simulated telemetry collector degradation active.";
    } else if (this.circuitBreaker.isOpen(ctx.tenantId)) {
      status = "DEGRADED";
      degradedMode = true;
      degradedReason =
        "Tenant circuit breaker is open; telemetry window persisted in degraded mode.";
    } else {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const payload: TelemetryWindowPayload = {
      serviceName: input.serviceName,
      windowSeconds: input.windowSeconds,
      headSampleRate: input.headSampleRate,
      latencyThresholdMs: input.latencyThresholdMs,
      costAnomalyUsd: input.costAnomalyUsd,
      metrics,
      retainedSpans,
      anomalyAcknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      reviewerNotes: null,
      degradedMode,
      degradedReason,
    };

    const auditChecksum = computeSha256Hex({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      idempotency_key: effectiveIdempotencyKey,
      status,
      payload_json: payload,
    });

    const row = await this.repository.insert({
      id: crypto.randomUUID(),
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      idempotency_key: effectiveIdempotencyKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: this.feature_id,
      resource_id: row.id,
      units_consumed: input.spans.length,
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return {
      data: row,
      event: this.createEvent(row, "ingested"),
      replayed: false,
    };
  }

  async list(
    ctx: TelemetryActorContext,
    limit = 50,
  ): Promise<CoreStateRow<TelemetryWindowPayload>[]> {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit) || 50), 100);
    return this.repository.listByTenant(ctx.tenantId, safeLimit);
  }

  async getById(
    ctx: TelemetryActorContext,
    id: string,
  ): Promise<CoreStateRow<TelemetryWindowPayload>> {
    const parsed = DeleteTelemetryWindowSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid telemetry window identifier.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const row = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Telemetry window '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async updateWindow(
    ctx: TelemetryActorContext,
    rawInput: unknown,
  ): Promise<UpdateTelemetryWindowResult> {
    const parsedResult = UpdateTelemetryWindowSchema.safeParse(rawInput);
    if (!parsedResult.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid telemetry window update payload.",
        400,
        { issues: parsedResult.error.issues },
      );
    }

    const input = parsedResult.data;
    const existing = await this.repository.findById(ctx.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Telemetry window '${input.id}' not found.`,
        404,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Version conflict for telemetry window '${input.id}': expected ${input.expectedVersion}, found ${existing.version}.`,
        409,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    let nextStatus: CoreExecutionStatus = existing.status;
    let degradedMode = existing.payload_json.degradedMode;
    let degradedReason = existing.payload_json.degradedReason;

    if (input.simulateDegraded === true) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
      nextStatus = "DEGRADED";
      degradedMode = true;
      degradedReason = "Simulated telemetry collector degradation active.";
    } else if (input.simulateDegraded === false) {
      this.circuitBreaker.setTenantDegraded(ctx.tenantId, false);
      this.circuitBreaker.recordSuccess(ctx.tenantId);
      nextStatus = "COMPLETED";
      degradedMode = false;
      degradedReason = null;
    }

    const nowIso = new Date().toISOString();
    const anomalyAcknowledged =
      input.acknowledgeAnomaly !== undefined
        ? input.acknowledgeAnomaly
        : existing.payload_json.anomalyAcknowledged;

    const updatedPayload: TelemetryWindowPayload = {
      ...existing.payload_json,
      anomalyAcknowledged,
      acknowledgedBy:
        input.acknowledgeAnomaly === true
          ? ctx.actorId
          : input.acknowledgeAnomaly === false
            ? null
            : existing.payload_json.acknowledgedBy,
      acknowledgedAt:
        input.acknowledgeAnomaly === true
          ? nowIso
          : input.acknowledgeAnomaly === false
            ? null
            : existing.payload_json.acknowledgedAt,
      reviewerNotes:
        input.reviewerNotes !== undefined
          ? input.reviewerNotes
          : existing.payload_json.reviewerNotes,
      degradedMode,
      degradedReason,
    };

    const auditChecksum = computeSha256Hex({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      id: existing.id,
      version: input.expectedVersion + 1,
      status: nextStatus,
      payload_json: updatedPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: existing.id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payload_json: updatedPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Concurrent modification detected for telemetry window '${input.id}'.`,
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

    return {
      data: updated,
      event: this.createEvent(updated, "updated"),
    };
  }

  async remove(
    ctx: TelemetryActorContext,
    rawInput: unknown,
  ): Promise<DeleteTelemetryWindowResult> {
    const parsedResult = DeleteTelemetryWindowSchema.safeParse(rawInput);
    if (!parsedResult.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid telemetry window delete payload.",
        400,
        { issues: parsedResult.error.issues },
      );
    }

    const deleted = await this.repository.deleteById(
      ctx.tenantId,
      parsedResult.data.id,
    );
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Telemetry window '${parsedResult.data.id}' not found.`,
        404,
      );
    }

    return {
      deleted: true,
      id: parsedResult.data.id,
    };
  }
}
