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
  buildMlNotebookHarnessPayload,
  createMlNotebookHarnessSupabaseRepository,
  evaluateNotebookMetrics,
} from "./data_science_ml_notebook_evaluation_harness_adapter";
import {
  CreateMlNotebookHarnessSchema,
  DeleteMlNotebookHarnessSchema,
  HOLDOUT_GRADE_SLA_MS,
  ML_NOTEBOOK_HARNESS_EVENT_SOURCE,
  ML_NOTEBOOK_HARNESS_EVENT_TYPE,
  ML_NOTEBOOK_HARNESS_FEATURE_ID,
  UpdateMlNotebookHarnessSchema,
  type MlNotebookHarnessPayload,
  type MlNotebookHarnessRow,
} from "./data_science_ml_notebook_evaluation_harness_schema";

export interface MlNotebookHarnessContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface MlNotebookHarnessServiceDeps {
  repository?: CoreStateRepository<MlNotebookHarnessPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class MlNotebookHarnessService {
  readonly feature_id = ML_NOTEBOOK_HARNESS_FEATURE_ID;
  readonly event_type = ML_NOTEBOOK_HARNESS_EVENT_TYPE;

  private readonly repository: CoreStateRepository<MlNotebookHarnessPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: MlNotebookHarnessServiceDeps = {}) {
    this.repository = deps.repository ?? createMlNotebookHarnessSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for ML notebook evaluation harness.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: MlNotebookHarnessRow,
    action: "EVALUATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: ML_NOTEBOOK_HARNESS_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateSessionId: row.payload_json.candidateSessionId,
        harnessMode: row.payload_json.harnessMode,
        notebookRuntime: row.payload_json.notebookRuntime,
        dataLeakageDetected: row.payload_json.dataLeakageDetected,
        rmse: row.payload_json.rmse,
        rocAuc: row.payload_json.rocAuc,
        overallScorePct: row.payload_json.overallScorePct,
        version: row.version,
      },
    });
  }

  async evaluate(ctx: MlNotebookHarnessContext, rawInput: unknown): Promise<{
    data: MlNotebookHarnessRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateMlNotebookHarnessSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid ML notebook evaluation harness payload.",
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
    const payload = buildMlNotebookHarnessPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.holdoutPredictions.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "EVALUATED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<MlNotebookHarnessRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<MlNotebookHarnessRow> {
    const parsed = DeleteMlNotebookHarnessSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid ML notebook evaluation ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `ML notebook evaluation '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: MlNotebookHarnessContext, rawInput: unknown): Promise<{
    data: MlNotebookHarnessRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateMlNotebookHarnessSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid ML notebook evaluation update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `ML notebook evaluation '${parsed.data.id}' not found.`,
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
    const nextRuntime = parsed.data.notebookRuntime ?? existing.payload_json.notebookRuntime;
    const nextSeed = parsed.data.deterministicSeed ?? existing.payload_json.deterministicSeed;
    const nextFeatureColumns =
      parsed.data.featureColumnsUsed ?? existing.payload_json.featureColumnsUsed;
    const nextForbiddenColumns =
      parsed.data.forbiddenLeakColumns ?? existing.payload_json.forbiddenLeakColumns;
    const nextPredictions =
      parsed.data.holdoutPredictions ?? existing.payload_json.holdoutPredictions;
    const nextSqlPassed =
      parsed.data.sqlQueriesPassed ?? existing.payload_json.sqlQueriesPassed;
    const nextSqlTotal = parsed.data.sqlQueriesTotal ?? existing.payload_json.sqlQueriesTotal;

    const startNs = process.hrtime.bigint();
    const metrics = evaluateNotebookMetrics({
      featureColumnsUsed: nextFeatureColumns,
      forbiddenLeakColumns: nextForbiddenColumns,
      holdoutPredictions: nextPredictions,
      sqlQueriesPassed: nextSqlPassed,
      sqlQueriesTotal: nextSqlTotal,
    });
    const notebookDigestSha256 = computeSha256Hex({
      tenantId: ctx.tenantId,
      candidateSessionId: existing.payload_json.candidateSessionId,
      notebookRuntime: nextRuntime,
      deterministicSeed: nextSeed,
      featureColumnsUsed: nextFeatureColumns,
      forbiddenLeakColumns: nextForbiddenColumns,
      holdoutPredictions: nextPredictions,
      sqlQueriesPassed: nextSqlPassed,
      sqlQueriesTotal: nextSqlTotal,
    });
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    const holdoutGradeLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

    const updatedPayload: MlNotebookHarnessPayload = {
      ...existing.payload_json,
      notebookRuntime: nextRuntime,
      deterministicSeed: nextSeed,
      harnessMode: nextDegraded ? "STATIC_AST_CHECK_FALLBACK" : "SANDBOXED_KERNEL_EXECUTION",
      featureColumnsUsed: nextFeatureColumns,
      forbiddenLeakColumns: nextForbiddenColumns,
      leakedColumnsDetected: metrics.leakedColumnsDetected,
      dataLeakageDetected: metrics.dataLeakageDetected,
      holdoutPredictions: nextPredictions,
      rmse: metrics.rmse,
      rocAuc: metrics.rocAuc,
      sqlQueriesPassed: nextSqlPassed,
      sqlQueriesTotal: nextSqlTotal,
      overallScorePct: metrics.overallScorePct,
      holdoutGradeLatencyMs,
      withinHoldoutSla: holdoutGradeLatencyMs < HOLDOUT_GRADE_SLA_MS,
      notebookDigestSha256,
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
    const parsed = DeleteMlNotebookHarnessSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid ML notebook evaluation ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `ML notebook evaluation '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
