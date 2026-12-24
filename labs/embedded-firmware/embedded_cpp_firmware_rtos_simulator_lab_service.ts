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
  buildEmbeddedFirmwareLabPayload,
  computeFirmwareScorePct,
  createEmbeddedFirmwareLabSupabaseRepository,
} from "./embedded_cpp_firmware_rtos_simulator_lab_adapter";
import {
  CreateEmbeddedFirmwareLabSchema,
  DeleteEmbeddedFirmwareLabSchema,
  EMBEDDED_FIRMWARE_LAB_EVENT_SOURCE,
  EMBEDDED_FIRMWARE_LAB_EVENT_TYPE,
  EMBEDDED_FIRMWARE_LAB_FEATURE_ID,
  MAX_COMPILE_AND_RUN_SLA_MS,
  UpdateEmbeddedFirmwareLabSchema,
  type EmbeddedFirmwareLabPayload,
  type EmbeddedFirmwareLabRow,
} from "./embedded_cpp_firmware_rtos_simulator_lab_schema";

export interface EmbeddedFirmwareLabContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface EmbeddedFirmwareLabServiceDeps {
  repository?: CoreStateRepository<EmbeddedFirmwareLabPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class EmbeddedFirmwareLabService {
  readonly feature_id = EMBEDDED_FIRMWARE_LAB_FEATURE_ID;
  readonly event_type = EMBEDDED_FIRMWARE_LAB_EVENT_TYPE;

  private readonly repository: CoreStateRepository<EmbeddedFirmwareLabPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: EmbeddedFirmwareLabServiceDeps = {}) {
    this.repository = deps.repository ?? createEmbeddedFirmwareLabSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for embedded firmware lab.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: EmbeddedFirmwareLabRow,
    action: "EVALUATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: EMBEDDED_FIRMWARE_LAB_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        targetMcu: row.payload_json.targetMcu,
        labMode: row.payload_json.labMode,
        firmwareScorePct: row.payload_json.firmwareScorePct,
        memorySafe: row.payload_json.memorySafe,
        withinCycleBudget: row.payload_json.withinCycleBudget,
        withinExecSla: row.payload_json.withinExecSla,
        version: row.version,
      },
    });
  }

  async evaluate(ctx: EmbeddedFirmwareLabContext, rawInput: unknown): Promise<{
    data: EmbeddedFirmwareLabRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateEmbeddedFirmwareLabSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid embedded firmware lab payload.",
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
    const payload = buildEmbeddedFirmwareLabPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.peripheralsTested.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "EVALUATED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<EmbeddedFirmwareLabRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<EmbeddedFirmwareLabRow> {
    const parsed = DeleteEmbeddedFirmwareLabSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid embedded firmware lab ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Embedded firmware lab '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: EmbeddedFirmwareLabContext, rawInput: unknown): Promise<{
    data: EmbeddedFirmwareLabRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateEmbeddedFirmwareLabSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid embedded firmware lab update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Embedded firmware lab '${parsed.data.id}' not found.`,
        404,
      );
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
    const nextLabMode: EmbeddedFirmwareLabPayload["labMode"] = nextDegraded
      ? "STATIC_ASAN_TRACE_FALLBACK"
      : "RTOS_QEMU_SIMULATOR";

    const nextPeripherals =
      parsed.data.peripheralsTested ?? existing.payload_json.peripheralsTested;
    const nextAsanErrorsCount =
      parsed.data.asanErrorsCount ?? existing.payload_json.asanErrorsCount;
    const nextCycleBudgetUsed =
      parsed.data.cycleBudgetUsed ?? existing.payload_json.cycleBudgetUsed;
    const nextCycleBudgetLimit =
      parsed.data.cycleBudgetLimit ?? existing.payload_json.cycleBudgetLimit;
    const nextCompileAndRunMs =
      parsed.data.compileAndRunMs ?? existing.payload_json.compileAndRunMs;

    const memorySafe = nextAsanErrorsCount === 0;
    const withinCycleBudget = nextCycleBudgetUsed <= nextCycleBudgetLimit;
    const withinExecSla = nextCompileAndRunMs < MAX_COMPILE_AND_RUN_SLA_MS;
    const firmwareScorePct = computeFirmwareScorePct({
      memorySafe,
      withinCycleBudget,
      peripheralsTested: nextPeripherals,
    });

    const traceDigestSha256 = computeSha256Hex({
      tenantId: ctx.tenantId,
      candidateSessionId: existing.payload_json.candidateSessionId,
      targetMcu: existing.payload_json.targetMcu,
      peripheralsTested: nextPeripherals,
      asanErrorsCount: nextAsanErrorsCount,
      cycleBudgetUsed: nextCycleBudgetUsed,
      cycleBudgetLimit: nextCycleBudgetLimit,
      compileAndRunMs: nextCompileAndRunMs,
      labMode: nextLabMode,
    });

    const updatedPayload: EmbeddedFirmwareLabPayload = {
      ...existing.payload_json,
      peripheralsTested: nextPeripherals,
      asanErrorsCount: nextAsanErrorsCount,
      cycleBudgetUsed: nextCycleBudgetUsed,
      cycleBudgetLimit: nextCycleBudgetLimit,
      compileAndRunMs: nextCompileAndRunMs,
      memorySafe,
      withinCycleBudget,
      withinExecSla,
      firmwareScorePct,
      labMode: nextLabMode,
      traceDigestSha256,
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
    const parsed = DeleteEmbeddedFirmwareLabSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid embedded firmware lab ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Embedded firmware lab '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
