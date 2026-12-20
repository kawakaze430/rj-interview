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
  auditExecPmModel,
  buildExecPmCaseRoomPayload,
  createExecPmCaseRoomSupabaseRepository,
} from "./executive_pm_live_case_study_model_room_adapter";
import {
  CreateExecPmCaseRoomSchema,
  DeleteExecPmCaseRoomSchema,
  EXEC_PM_CASE_ROOM_EVENT_SOURCE,
  EXEC_PM_CASE_ROOM_EVENT_TYPE,
  EXEC_PM_CASE_ROOM_FEATURE_ID,
  UpdateExecPmCaseRoomSchema,
  type ExecPmCaseRoomPayload,
  type ExecPmCaseRoomRow,
} from "./executive_pm_live_case_study_model_room_schema";

export interface ExecPmCaseRoomContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface ExecPmCaseRoomServiceDeps {
  repository?: CoreStateRepository<ExecPmCaseRoomPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class ExecutivePmLiveCaseStudyModelRoomService {
  readonly feature_id = EXEC_PM_CASE_ROOM_FEATURE_ID;
  readonly event_type = EXEC_PM_CASE_ROOM_EVENT_TYPE;

  private readonly repository: CoreStateRepository<ExecPmCaseRoomPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: ExecPmCaseRoomServiceDeps = {}) {
    this.repository = deps.repository ?? createExecPmCaseRoomSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for Executive & PM case room.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: ExecPmCaseRoomRow,
    action: "EVALUATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: EXEC_PM_CASE_ROOM_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateSessionId: row.payload_json.candidateSessionId,
        caseType: row.payload_json.caseType,
        roomMode: row.payload_json.roomMode,
        formulaIntegrityScorePct: row.payload_json.formulaIntegrityScorePct,
        ltvToCacRatio: row.payload_json.ltvToCacRatio,
        cacPaybackMonths: row.payload_json.cacPaybackMonths,
        version: row.version,
      },
    });
  }

  async evaluate(ctx: ExecPmCaseRoomContext, rawInput: unknown): Promise<{
    data: ExecPmCaseRoomRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateExecPmCaseRoomSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid Executive & PM case room payload.", 400, {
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

    const audit = auditExecPmModel(
      parsed.data.cells,
      parsed.data.cacUsd,
      parsed.data.ltvUsd,
      parsed.data.monthlyGrossMarginUsd,
    );
    if (audit.circularReferenceDetected) {
      throw new DomainError(
        "CIRCULAR_FORMULA_DETECTED",
        "Circular formula dependency detected across model cells.",
        400,
      );
    }

    const degraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildExecPmCaseRoomPayload(parsed.data, ctx.tenantId, degraded, audit);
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
      units_consumed: Math.max(1, payload.cellsTotal),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "EVALUATED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<ExecPmCaseRoomRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<ExecPmCaseRoomRow> {
    const parsed = DeleteExecPmCaseRoomSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid Executive & PM case room ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Executive & PM case room '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: ExecPmCaseRoomContext, rawInput: unknown): Promise<{
    data: ExecPmCaseRoomRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateExecPmCaseRoomSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid Executive & PM case room update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Executive & PM case room '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const nextCells = parsed.data.cells ?? existing.payload_json.cells;
    const nextCacUsd = parsed.data.cacUsd ?? existing.payload_json.cacUsd;
    const nextLtvUsd = parsed.data.ltvUsd ?? existing.payload_json.ltvUsd;
    const nextMonthlyGrossMarginUsd =
      parsed.data.monthlyGrossMarginUsd ?? existing.payload_json.monthlyGrossMarginUsd;

    const audit = auditExecPmModel(nextCells, nextCacUsd, nextLtvUsd, nextMonthlyGrossMarginUsd);
    if (audit.circularReferenceDetected) {
      throw new DomainError(
        "CIRCULAR_FORMULA_DETECTED",
        "Circular formula dependency detected across model cells.",
        400,
      );
    }

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";

    const updatedPayload: ExecPmCaseRoomPayload = {
      ...existing.payload_json,
      roomMode: nextDegraded ? "STATIC_SHEET_AUDIT_FALLBACK" : "LIVE_SPREADSHEET_MODEL_ROOM",
      cells: nextCells,
      cellsTotal: audit.cellsTotal,
      outputCellsTotal: audit.outputCellsTotal,
      hardcodedOutputCellsCount: audit.hardcodedOutputCellsCount,
      circularReferenceDetected: audit.circularReferenceDetected,
      formulaIntegrityScorePct: audit.formulaIntegrityScorePct,
      cacUsd: nextCacUsd,
      ltvUsd: nextLtvUsd,
      monthlyGrossMarginUsd: nextMonthlyGrossMarginUsd,
      ltvToCacRatio: audit.ltvToCacRatio,
      cacPaybackMonths: audit.cacPaybackMonths,
      probeLatencyMs: audit.probeLatencyMs,
      withinProbeSla: audit.withinProbeSla,
      modelDigestSha256: computeSha256Hex({
        tenantId: ctx.tenantId,
        candidateSessionId: existing.payload_json.candidateSessionId,
        caseType: existing.payload_json.caseType,
        cacUsd: nextCacUsd,
        ltvUsd: nextLtvUsd,
        monthlyGrossMarginUsd: nextMonthlyGrossMarginUsd,
        cells: nextCells,
      }),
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
    const parsed = DeleteExecPmCaseRoomSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid Executive & PM case room ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Executive & PM case room '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
