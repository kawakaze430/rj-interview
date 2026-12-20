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
  buildCefrEvaluationPayload,
  createCefrEvaluatorSupabaseRepository,
} from "./certified_cefr_a1_c2_spoken_language_evaluator_adapter";
import {
  CEFR_EVALUATOR_EVENT_SOURCE,
  CEFR_EVALUATOR_EVENT_TYPE,
  CEFR_EVALUATOR_FEATURE_ID,
  CreateCefrEvaluationSchema,
  DeleteCefrEvaluationSchema,
  UpdateCefrEvaluationSchema,
  type CefrEvaluationPayload,
  type CefrEvaluationRow,
} from "./certified_cefr_a1_c2_spoken_language_evaluator_schema";

export interface CefrEvaluationContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface CefrEvaluationServiceDeps {
  repository?: CoreStateRepository<CefrEvaluationPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class CefrLanguageEvaluatorService {
  readonly feature_id = CEFR_EVALUATOR_FEATURE_ID;
  readonly event_type = CEFR_EVALUATOR_EVENT_TYPE;

  private readonly repository: CoreStateRepository<CefrEvaluationPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CefrEvaluationServiceDeps = {}) {
    this.repository = deps.repository ?? createCefrEvaluatorSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for CEFR spoken language evaluator.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: CefrEvaluationRow,
    action: "EVALUATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: CEFR_EVALUATOR_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        languageCode: row.payload_json.languageCode,
        cefrBand: row.payload_json.cefrBand,
        compositeScore: row.payload_json.compositeScore,
        evaluatorMode: row.payload_json.evaluatorMode,
        certificateIssued: row.payload_json.certificateIssued,
        meetsCalibrationTarget: row.payload_json.meetsCalibrationTarget,
        version: row.version,
      },
    });
  }

  async evaluate(ctx: CefrEvaluationContext, rawInput: unknown): Promise<{
    data: CefrEvaluationRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateCefrEvaluationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid CEFR evaluation payload.", 400, {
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
    const payload = buildCefrEvaluationPayload(parsed.data, ctx.tenantId, degraded);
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

    return { data: row, event: this.makeEvent(row, "EVALUATED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<CefrEvaluationRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<CefrEvaluationRow> {
    const parsed = DeleteCefrEvaluationSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid CEFR evaluation ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `CEFR evaluation '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: CefrEvaluationContext, rawInput: unknown): Promise<{
    data: CefrEvaluationRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateCefrEvaluationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid CEFR evaluation update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `CEFR evaluation '${parsed.data.id}' not found.`, 404);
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
    const nextReviewerNotes =
      parsed.data.reviewerNotes !== undefined
        ? parsed.data.reviewerNotes
        : existing.payload_json.reviewerNotes;
    const nextHumanRaterKappa =
      parsed.data.humanRaterKappa !== undefined
        ? parsed.data.humanRaterKappa
        : existing.payload_json.humanRaterKappa ?? undefined;

    const rebuiltPayload = buildCefrEvaluationPayload(
      {
        candidateId: existing.payload_json.candidateId,
        languageCode: existing.payload_json.languageCode,
        fluencyScore: parsed.data.fluencyScore ?? existing.payload_json.fluencyScore,
        phonologyScore: parsed.data.phonologyScore ?? existing.payload_json.phonologyScore,
        lexicalRangeScore:
          parsed.data.lexicalRangeScore ?? existing.payload_json.lexicalRangeScore,
        grammarScore: parsed.data.grammarScore ?? existing.payload_json.grammarScore,
        humanRaterKappa: nextHumanRaterKappa,
        simulateDegraded: nextDegraded,
      },
      ctx.tenantId,
      nextDegraded,
      nextReviewerNotes,
    );

    const updatedPayload: CefrEvaluationPayload = {
      ...rebuiltPayload,
      certificateIssued: !nextDegraded && rebuiltPayload.certificateIssued,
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
    const parsed = DeleteCefrEvaluationSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid CEFR evaluation ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `CEFR evaluation '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
