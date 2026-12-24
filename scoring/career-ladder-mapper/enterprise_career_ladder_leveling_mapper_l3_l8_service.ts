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
  buildCareerLadderMapPayload,
  createCareerLadderMapperSupabaseRepository,
} from "./enterprise_career_ladder_leveling_mapper_l3_l8_adapter";
import {
  CAREER_LADDER_MAPPER_EVENT_SOURCE,
  CAREER_LADDER_MAPPER_EVENT_TYPE,
  CAREER_LADDER_MAPPER_FEATURE_ID,
  CreateCareerLadderMapSchema,
  DeleteCareerLadderMapSchema,
  UpdateCareerLadderMapSchema,
  type CareerLadderMapPayload,
  type CareerLadderMapRow,
} from "./enterprise_career_ladder_leveling_mapper_l3_l8_schema";

export interface CareerLadderMapperContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface CareerLadderMapperServiceDeps {
  repository?: CoreStateRepository<CareerLadderMapPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class EnterpriseCareerLadderMapperService {
  readonly feature_id = CAREER_LADDER_MAPPER_FEATURE_ID;
  readonly event_type = CAREER_LADDER_MAPPER_EVENT_TYPE;

  private readonly repository: CoreStateRepository<CareerLadderMapPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CareerLadderMapperServiceDeps = {}) {
    this.repository = deps.repository ?? createCareerLadderMapperSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for career-ladder leveling mapper.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: CareerLadderMapRow,
    action: "MAPPED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: CAREER_LADDER_MAPPER_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateSessionId: row.payload_json.candidateSessionId,
        track: row.payload_json.track,
        targetLevel: row.payload_json.targetLevel,
        recommendedLevel: row.payload_json.recommendedLevel,
        downLevelRisk: row.payload_json.downLevelRisk,
        version: row.version,
      },
    });
  }

  async mapLevels(ctx: CareerLadderMapperContext, rawInput: unknown): Promise<{
    data: CareerLadderMapRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateCareerLadderMapSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid career-ladder mapper payload.", 400, {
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
    const payload = buildCareerLadderMapPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, parsed.data.competencies.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "MAPPED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<CareerLadderMapRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<CareerLadderMapRow> {
    const parsed = DeleteCareerLadderMapSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid career-ladder map ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Career-ladder map '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: CareerLadderMapperContext, rawInput: unknown): Promise<{
    data: CareerLadderMapRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateCareerLadderMapSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid career-ladder map update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Career-ladder map '${parsed.data.id}' not found.`, 404);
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

    const updatedPayload: CareerLadderMapPayload = {
      ...existing.payload_json,
      mapperMode: nextDegraded ? "RULE_TABLE_FALLBACK" : "WEIGHTED_COMPETENCY_MATRIX",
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
    const parsed = DeleteCareerLadderMapSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid career-ladder map ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Career-ladder map '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
