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
  buildInterviewerCoachingPayload,
  createInterviewerCoachingSupabaseRepository,
} from "./human_interviewer_quality_coaching_analytics_adapter";
import {
  CreateInterviewerCoachingSchema,
  DeleteInterviewerCoachingSchema,
  INTERVIEWER_COACHING_EVENT_SOURCE,
  INTERVIEWER_COACHING_EVENT_TYPE,
  INTERVIEWER_COACHING_FEATURE_ID,
  UpdateInterviewerCoachingSchema,
  type InterviewerCoachingPayload,
  type InterviewerCoachingRow,
} from "./human_interviewer_quality_coaching_analytics_schema";

export interface InterviewerCoachingContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface InterviewerCoachingServiceDeps {
  repository?: CoreStateRepository<InterviewerCoachingPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class HumanInterviewerCoachingService {
  readonly feature_id = INTERVIEWER_COACHING_FEATURE_ID;
  readonly event_type = INTERVIEWER_COACHING_EVENT_TYPE;

  private readonly repository: CoreStateRepository<InterviewerCoachingPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: InterviewerCoachingServiceDeps = {}) {
    this.repository = deps.repository ?? createInterviewerCoachingSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for interviewer coaching analytics.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: InterviewerCoachingRow,
    action: "ANALYZED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: INTERVIEWER_COACHING_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        interviewerId: row.payload_json.interviewerId,
        interviewerQualityScorePct: row.payload_json.interviewerQualityScorePct,
        legalRiskFlagsCount: row.payload_json.legalRiskFlagsCount,
        version: row.version,
      },
    });
  }

  async analyze(ctx: InterviewerCoachingContext, rawInput: unknown): Promise<{
    data: InterviewerCoachingRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateInterviewerCoachingSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid interviewer coaching payload.", 400, {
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
    const payload = buildInterviewerCoachingPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, parsed.data.turns.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "ANALYZED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<InterviewerCoachingRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(
    tenantId: string,
    id: string,
    actorId?: string,
  ): Promise<InterviewerCoachingRow> {
    const parsed = DeleteInterviewerCoachingSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid coaching digest ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Coaching digest '${parsed.data.id}' not found.`, 404);
    }
    if (
      actorId !== undefined &&
      row.payload_json.privateDigestOnly === true &&
      row.actor_id !== actorId
    ) {
      throw new DomainError(
        "FORBIDDEN_PRIVATE_DIGEST",
        "Private interviewer coaching digest is restricted to its owner.",
        403,
      );
    }
    return row;
  }

  async update(ctx: InterviewerCoachingContext, rawInput: unknown): Promise<{
    data: InterviewerCoachingRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateInterviewerCoachingSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid coaching update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Coaching digest '${parsed.data.id}' not found.`, 404);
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

    const updatedPayload: InterviewerCoachingPayload = {
      ...existing.payload_json,
      analyticsMode: nextDegraded ? "TALK_RATIO_ONLY_FALLBACK" : "FULL_TRANSCRIPT_AUDITOR",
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
    const parsed = DeleteInterviewerCoachingSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid coaching digest ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Coaching digest '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
