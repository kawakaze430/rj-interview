import { requestPacingEvidence } from "./r38-pacing";
import type { AtomicUsageStateRepository } from "../shared/supabase_state_repository";
import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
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
} from "../shared/production_kernel";
import {
  analyzeMultilingualPacing,
  analyzeMultilingualPacingFallback,
} from "./multilingual_accent_pacing_analysis_adapter";
import {
  CreateAccentPacingSchema,
  DeleteAccentPacingSchema,
  UpdateAccentPacingSchema,
  type AccentPacingPayload,
  type CreateAccentPacingInput,
  type UpdateAccentPacingInput,
} from "./multilingual_accent_pacing_analysis_schema";

export const MULTILINGUAL_PACING_FEATURE_ID = "R04-F04";
export const MULTILINGUAL_PACING_EVENT_TYPE =
  "com.vitatalent.r04.multilingual_accent_pacing_analysis.v1";
export const MULTILINGUAL_PACING_EVENT_SOURCE =
  "/rj-interview/core/multilingual/accent-pacing-analysis";

export interface MultilingualAccentPacingServiceDeps {
  repository: CoreStateRepository<AccentPacingPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  eventSink?: (
    event: CloudEventEnvelope<AccentPacingPayload>,
  ) => void | Promise<void>;
}

export interface AccentPacingServiceResult {
  record: CoreStateRow<AccentPacingPayload>;
  event: CloudEventEnvelope<AccentPacingPayload>;
  idempotentReplay: boolean;
  degraded: boolean;
}

export class MultilingualAccentPacingService {
  private readonly repository: CoreStateRepository<AccentPacingPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;
  private readonly eventSink?: (
    event: CloudEventEnvelope<AccentPacingPayload>,
  ) => void | Promise<void>;

  constructor(deps: MultilingualAccentPacingServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
    this.eventSink = deps.eventSink;
  }

  private enforceRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for multilingual accent and pacing analysis.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  private buildEventForRow(
    row: CoreStateRow<AccentPacingPayload>,
  ): CloudEventEnvelope<AccentPacingPayload> {
    return buildCloudEvent<AccentPacingPayload>({
      source: MULTILINGUAL_PACING_EVENT_SOURCE,
      type: MULTILINGUAL_PACING_EVENT_TYPE,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: row.payload_json,
    });
  }

  private async executeAnalysisWithCircuitBreaker(
    tenantId: string,
    input: CreateAccentPacingInput,
  ): Promise<{ payload: AccentPacingPayload; status: CoreExecutionStatus }> {
    if (input.simulateDegraded || this.circuitBreaker.isOpen(tenantId)) {
      return {
        payload: analyzeMultilingualPacingFallback(input),
        status: "DEGRADED",
      };
    }

    try {
      const start = Date.now();
      const evidence = await requestPacingEvidence(input);
      const payload = analyzeMultilingualPacing(input, evidence);
      payload.latencyMs = Math.max(0, Date.now() - start);
      this.circuitBreaker.recordSuccess(tenantId);
      return { payload, status: "COMPLETED" };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      this.circuitBreaker.recordFailure(tenantId);
      return {
        payload: analyzeMultilingualPacingFallback(input),
        status: "DEGRADED",
      };
    }
  }

  async analyze(
    principal: AuthenticatedPrincipal,
    input: CreateAccentPacingInput,
    idempotencyKey: string,
  ): Promise<AccentPacingServiceResult> {
    const normalizedKey = idempotencyKey.trim();
    if (!normalizedKey || normalizedKey.length > 128) {
      throw new DomainError(
        "INVALID_IDEMPOTENCY_KEY",
        "idempotencyKey must be a non-empty string up to 128 characters.",
        400,
      );
    }

    const parsed = CreateAccentPacingSchema.safeParse(input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid multilingual accent and pacing analysis payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    this.enforceRateLimit(principal.tenantId);

    const repository = this.repository as CoreStateRepository<AccentPacingPayload> & Partial<AtomicUsageStateRepository<AccentPacingPayload>>;
    const existing = repository.insertWithUsage ? null : await repository.findByIdempotencyKey(
      principal.tenantId,
      normalizedKey,
    );
    if (existing) {
      if (existing.actor_id !== principal.actorId) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "Request key already used.", 409);
      }
      const replayEvent = this.buildEventForRow(existing);
      return {
        record: existing,
        event: replayEvent,
        idempotentReplay: true,
        degraded: existing.status === "DEGRADED",
      };
    }

    const { payload, status } = await this.executeAnalysisWithCircuitBreaker(
      principal.tenantId,
      parsed.data,
    );

    const auditChecksum = computeSha256Hex({
      featureId: MULTILINGUAL_PACING_FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      idempotencyKey: normalizedKey,
      status,
      payload,
    });

    const state: Parameters<CoreStateRepository<AccentPacingPayload>["insert"]>[0] = {
      id: crypto.randomUUID(),
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: normalizedKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    };
    const commit = repository.insertWithUsage
      ? await repository.insertWithUsage(state, {
          units: 1, eventType: MULTILINGUAL_PACING_EVENT_TYPE,
          requestFingerprint: computeSha256Hex({ actor: principal.actorId, input: parsed.data }),
        })
      : null;
    const record = commit ? commit.row : await repository.insert(state);
    if (!commit) {
      await this.repository.recordUsage({
        tenant_id: principal.tenantId,
        actor_id: principal.actorId,
        feature_id: MULTILINGUAL_PACING_FEATURE_ID,
        resource_id: record.id,
        units_consumed: 1,
        event_type: MULTILINGUAL_PACING_EVENT_TYPE,
        audit_checksum: record.audit_checksum,
      });
    }
    const event = this.buildEventForRow(record);
    if (commit?.replayed) {
      return { record, event, idempotentReplay: true, degraded: record.status === "DEGRADED" };
    }

    if (this.eventSink) {
      await this.eventSink(event);
    }

    return {
      record,
      event,
      idempotentReplay: false,
      degraded: status === "DEGRADED",
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
    filters?: Parameters<CoreStateRepository<never>["listByTenant"]>[2],
  ): Promise<CoreStateRow<AccentPacingPayload>[]> {
    this.enforceRateLimit(principal.tenantId);
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(1, Math.trunc(limit)), 100)
      : 50;
    return this.repository.listByTenant(principal.tenantId, safeLimit, filters);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<AccentPacingPayload>> {
    const parsedId = DeleteAccentPacingSchema.safeParse({ id });
    if (!parsedId.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Analysis record id must be a valid UUID.",
        400,
        { issues: parsedId.error.issues },
      );
    }

    this.enforceRateLimit(principal.tenantId);

    const record = await this.repository.findById(
      principal.tenantId,
      parsedId.data.id,
    );
    if (!record) {
      throw new DomainError(
        "NOT_FOUND",
        "Multilingual accent and pacing analysis record not found.",
        404,
      );
    }
    return record;
  }

  async update(
    principal: AuthenticatedPrincipal,
    input: UpdateAccentPacingInput,
  ): Promise<AccentPacingServiceResult> {
    const parsed = UpdateAccentPacingSchema.safeParse(input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid update payload for multilingual accent and pacing analysis.",
        400,
        { issues: parsed.error.issues },
      );
    }

    this.enforceRateLimit(principal.tenantId);

    const existing = await this.repository.findById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Multilingual accent and pacing analysis record not found.",
        404,
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "CONFLICT",
        "Version conflict: record has been modified since last read.",
        409,
        {
          expectedVersion: parsed.data.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const shouldReanalyze =
      parsed.data.transcript !== undefined ||
      parsed.data.durationSeconds !== undefined;

    let nextPayload: AccentPacingPayload;
    let nextStatus: CoreExecutionStatus = existing.status;

    if (shouldReanalyze) {
      const reanalysisInput: CreateAccentPacingInput = {
        sessionId: existing.payload_json.sessionId,
        locale: existing.payload_json.locale,
        transcript: parsed.data.transcript ?? existing.payload_json.transcript,
        durationSeconds:
          parsed.data.durationSeconds ?? existing.payload_json.durationSeconds,
        pauseEvents: existing.payload_json.pauseEvents,
        ...(existing.payload_json.webhookUrl
          ? { webhookUrl: existing.payload_json.webhookUrl }
          : {}),
      };
      const analyzed = await this.executeAnalysisWithCircuitBreaker(
        principal.tenantId,
        reanalysisInput,
      );
      nextPayload = {
        ...analyzed.payload,
        ...(parsed.data.reviewerCalibrationNote !== undefined
          ? { reviewerCalibrationNote: parsed.data.reviewerCalibrationNote }
          : existing.payload_json.reviewerCalibrationNote !== undefined
            ? {
                reviewerCalibrationNote:
                  existing.payload_json.reviewerCalibrationNote,
              }
            : {}),
      };
      nextStatus = analyzed.status;
    } else {
      nextPayload = {
        ...existing.payload_json,
        ...(parsed.data.reviewerCalibrationNote !== undefined
          ? { reviewerCalibrationNote: parsed.data.reviewerCalibrationNote }
          : {}),
      };
    }

    const auditChecksum = computeSha256Hex({
      featureId: MULTILINGUAL_PACING_FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      recordId: existing.id,
      version: parsed.data.expectedVersion + 1,
      status: nextStatus,
      payload: nextPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: existing.id,
      expectedVersion: parsed.data.expectedVersion,
      status: nextStatus,
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Optimistic locking conflict: record was updated concurrently.",
        409,
        { expectedVersion: parsed.data.expectedVersion },
      );
    }

    const event = this.buildEventForRow(updated);

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: MULTILINGUAL_PACING_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: MULTILINGUAL_PACING_EVENT_TYPE,
      audit_checksum: updated.audit_checksum,
    });

    if (this.eventSink) {
      await this.eventSink(event);
    }

    return {
      record: updated,
      event,
      idempotentReplay: false,
      degraded: nextStatus === "DEGRADED",
    };
  }

  async remove(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<{ deleted: true; id: string }> {
    const parsed = DeleteAccentPacingSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Analysis record id must be a valid UUID.",
        400,
        { issues: parsed.error.issues },
      );
    }

    this.enforceRateLimit(principal.tenantId);

    const deleted = await this.repository.deleteById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        "Multilingual accent and pacing analysis record not found.",
        404,
      );
    }

    return { deleted: true, id: parsed.data.id };
  }
}
