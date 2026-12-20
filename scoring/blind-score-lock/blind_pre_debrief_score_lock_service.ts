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
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  applyBlindReadGate,
  buildBlindScoreLockPayload,
  createBlindScoreLockSupabaseRepository,
} from "./blind_pre_debrief_score_lock_adapter";
import {
  BLIND_SCORE_LOCK_EVENT_TYPE,
  BLIND_SCORE_LOCK_FEATURE_ID,
  CreateBlindScoreLockSchema,
  UpdateBlindScoreLockSchema,
  type BlindScoreLockPayload,
} from "./blind_pre_debrief_score_lock_schema";

export interface BlindScoreLockExecutionContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface BlindScoreLockResult {
  row: CoreStateRow<BlindScoreLockPayload>;
  replayed: boolean;
  event: CloudEventEnvelope<BlindScoreLockPayload>;
}

export class BlindScoreLockService {
  private readonly repository: CoreStateRepository<BlindScoreLockPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(options?: {
    repository?: CoreStateRepository<BlindScoreLockPayload>;
    circuitBreaker?: TenantCircuitBreaker;
    rateLimiter?: TenantTokenBucketLimiter;
  }) {
    this.repository = options?.repository ?? createBlindScoreLockSupabaseRepository();
    this.circuitBreaker = options?.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = options?.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async list(
    tenantId: string,
    limit = 50,
    options?: {
      status?: CoreExecutionStatus;
      search?: string;
      viewerInterviewerId?: string;
    },
  ): Promise<CoreStateRow<BlindScoreLockPayload>[]> {
    const rows = await this.repository.listByTenant(tenantId, limit, {
      status: options?.status,
      search: options?.search,
    });
    if (!options?.viewerInterviewerId) {
      return rows;
    }
    return rows.map((row) => ({
      ...row,
      payload_json: applyBlindReadGate(row.payload_json, options.viewerInterviewerId),
    }));
  }

  async getById(
    tenantId: string,
    id: string,
    viewerInterviewerId?: string,
  ): Promise<CoreStateRow<BlindScoreLockPayload>> {
    const row = await this.repository.findById(tenantId, id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Blind score-lock record ${id} not found`, 404);
    }
    if (!viewerInterviewerId) {
      return row;
    }
    return {
      ...row,
      payload_json: applyBlindReadGate(row.payload_json, viewerInterviewerId),
    };
  }

  async create(
    rawInput: unknown,
    ctx: BlindScoreLockExecutionContext,
  ): Promise<BlindScoreLockResult> {
    if (!this.rateLimiter.consume(ctx.tenantId)) {
      throw new DomainError("RATE_LIMIT_EXCEEDED", "Tenant rate limit exceeded", 429);
    }

    const parsed = CreateBlindScoreLockSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400,
      );
    }

    const idempotencyKey =
      ctx.idempotencyKey?.trim() ||
      computeSha256Hex({
        tenantId: ctx.tenantId,
        featureId: BLIND_SCORE_LOCK_FEATURE_ID,
        candidateSessionId: parsed.data.candidateSessionId,
        loopId: parsed.data.loopId,
      });

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      idempotencyKey,
    );
    if (existing) {
      return {
        row: existing,
        replayed: true,
        event: buildCloudEvent({
          type: BLIND_SCORE_LOCK_EVENT_TYPE,
          source: `/tenants/${ctx.tenantId}/scoring/blind-score-lock`,
          subject: existing.id,
          tenantId: ctx.tenantId,
          auditChecksum: existing.audit_checksum,
          data: existing.payload_json,
        }),
      };
    }

    const degradedMode =
      Boolean(parsed.data.simulateDegraded) ||
      this.circuitBreaker.isOpen(ctx.tenantId);

    const payload = buildBlindScoreLockPayload(
      parsed.data,
      ctx.tenantId,
      degradedMode,
    );
    const status = degradedMode ? "DEGRADED" : "COMPLETED";
    const id = `bsl_${crypto.randomUUID()}`;
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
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

    if (degradedMode) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: BLIND_SCORE_LOCK_FEATURE_ID,
      resource_id: row.id,
      units_consumed: parsed.data.interviewers.length,
      event_type: BLIND_SCORE_LOCK_EVENT_TYPE,
      audit_checksum: row.audit_checksum,
    });

    return {
      row,
      replayed: false,
      event: buildCloudEvent({
        type: BLIND_SCORE_LOCK_EVENT_TYPE,
        source: `/tenants/${ctx.tenantId}/scoring/blind-score-lock`,
        subject: row.id,
        tenantId: ctx.tenantId,
        auditChecksum: row.audit_checksum,
        data: row.payload_json,
      }),
    };
  }

  async update(
    rawInput: unknown,
    ctx: BlindScoreLockExecutionContext,
  ): Promise<BlindScoreLockResult> {
    if (!this.rateLimiter.consume(ctx.tenantId)) {
      throw new DomainError("RATE_LIMIT_EXCEEDED", "Tenant rate limit exceeded", 429);
    }

    const parsed = UpdateBlindScoreLockSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400,
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Blind score-lock record ${parsed.data.id} not found`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Expected version ${parsed.data.expectedVersion} does not match current version ${existing.version}`,
        409,
      );
    }

    if (parsed.data.unlockInterviewerId) {
      const target = existing.payload_json.interviewers.find(
        (i) => i.interviewerId === parsed.data.unlockInterviewerId,
      );
      if (target && target.submittedAt !== null) {
        throw new DomainError(
          "SCORE_LOCK_IMMUTABLE",
          `Interviewer ${target.interviewerId} scorecard is already locked and cannot be unlocked.`,
          409,
        );
      }
    }

    const nextInterviewers = existing.payload_json.interviewers.map((entry) => {
      if (
        parsed.data.submitInterviewerId &&
        entry.interviewerId === parsed.data.submitInterviewerId
      ) {
        if (entry.submittedAt !== null) {
          throw new DomainError(
            "SCORE_LOCK_IMMUTABLE",
            `Interviewer ${entry.interviewerId} has already locked their scorecard.`,
            409,
          );
        }
        return {
          ...entry,
          submittedAt: new Date().toISOString(),
          rating: parsed.data.submitRating ?? entry.rating ?? 4,
          evidenceQuotes:
            parsed.data.submitEvidenceQuotes && parsed.data.submitEvidenceQuotes.length > 0
              ? parsed.data.submitEvidenceQuotes
              : entry.evidenceQuotes,
        };
      }
      return entry;
    });

    const nextDegraded =
      parsed.data.simulateDegraded ?? existing.payload_json.degradedMode;
    const nextNotes =
      parsed.data.reviewerNotes ?? existing.payload_json.reviewerNotes;

    const updatedPayload = buildBlindScoreLockPayload(
      {
        candidateSessionId: existing.payload_json.candidateSessionId,
        loopId: existing.payload_json.loopId,
        aiCompositeScore: existing.payload_json.aiCompositeScore ?? 0,
        interviewers: nextInterviewers,
        simulateDegraded: nextDegraded,
      },
      ctx.tenantId,
      nextDegraded,
      nextNotes,
    );

    const status = nextDegraded ? "DEGRADED" : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      version: existing.version + 1,
      payload: updatedPayload,
    });

    const row = await this.repository.updateWithOptimisticLock({
      id: existing.id,
      tenantId: ctx.tenantId,
      expectedVersion: parsed.data.expectedVersion,
      status,
      payload_json: updatedPayload,
      audit_checksum: auditChecksum,
    });
    if (!row) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock conflict", 409);
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: BLIND_SCORE_LOCK_FEATURE_ID,
      resource_id: row.id,
      units_consumed: 1,
      event_type: BLIND_SCORE_LOCK_EVENT_TYPE,
      audit_checksum: row.audit_checksum,
    });

    return {
      row,
      replayed: false,
      event: buildCloudEvent({
        type: BLIND_SCORE_LOCK_EVENT_TYPE,
        source: `/tenants/${ctx.tenantId}/scoring/blind-score-lock`,
        subject: row.id,
        tenantId: ctx.tenantId,
        auditChecksum: row.audit_checksum,
        data: row.payload_json,
      }),
    };
  }

  async delete(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteById(tenantId, id);
  }
}
