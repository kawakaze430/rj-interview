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
  buildPstnWhatsappScreeningPayload,
  createPstnWhatsappScreeningSupabaseRepository,
} from "./high_volume_voice_first_pstn_whatsapp_screening_adapter";
import {
  CreatePstnWhatsappScreeningSchema,
  DeletePstnWhatsappScreeningSchema,
  LATENCY_SLA_MS,
  PSTN_WHATSAPP_SCREENING_EVENT_SOURCE,
  PSTN_WHATSAPP_SCREENING_EVENT_TYPE,
  PSTN_WHATSAPP_SCREENING_FEATURE_ID,
  ScreeningStatusFilterSchema,
  UpdatePstnWhatsappScreeningSchema,
  type PstnWhatsappScreeningPayload,
  type PstnWhatsappScreeningRow,
} from "./high_volume_voice_first_pstn_whatsapp_screening_schema";

export interface PstnWhatsappScreeningContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface PstnWhatsappScreeningListOptions {
  status?: string;
  search?: string;
}

export interface PstnWhatsappScreeningServiceDeps {
  repository?: CoreStateRepository<PstnWhatsappScreeningPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class PstnWhatsappScreeningService {
  readonly feature_id = PSTN_WHATSAPP_SCREENING_FEATURE_ID;
  readonly event_type = PSTN_WHATSAPP_SCREENING_EVENT_TYPE;

  private readonly repository: CoreStateRepository<PstnWhatsappScreeningPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: PstnWhatsappScreeningServiceDeps = {}) {
    this.repository = deps.repository ?? createPstnWhatsappScreeningSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for PSTN/WhatsApp screening.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: PstnWhatsappScreeningRow,
    action: "SCREENED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: PSTN_WHATSAPP_SCREENING_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        campaignId: row.payload_json.campaignId,
        channel: row.payload_json.channel,
        relayMode: row.payload_json.relayMode,
        frontlineReadinessScore: row.payload_json.frontlineReadinessScore,
        recommendedAdvance: row.payload_json.recommendedAdvance,
        within350msLatencySla: row.payload_json.within350msLatencySla,
        webhookVerified: row.payload_json.webhookVerified,
        version: row.version,
      },
    });
  }

  async create(ctx: PstnWhatsappScreeningContext, rawInput: unknown): Promise<{
    data: PstnWhatsappScreeningRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreatePstnWhatsappScreeningSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid PSTN/WhatsApp screening payload.", 400, {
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

    const latencyBreached = parsed.data.turnLatencyMs >= LATENCY_SLA_MS;
    const degraded =
      Boolean(parsed.data.simulateDegraded) ||
      this.circuitBreaker.isOpen(ctx.tenantId) ||
      latencyBreached;

    if (parsed.data.simulateDegraded || latencyBreached) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildPstnWhatsappScreeningPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.candidateResponseCount),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "SCREENED"), replayed: false };
  }

  async list(
    tenantId: string,
    limit = 50,
    options: PstnWhatsappScreeningListOptions = {},
  ): Promise<PstnWhatsappScreeningRow[]> {
    const clampedLimit = Math.min(Math.max(1, limit), 100);
    let parsedStatus: CoreExecutionStatus | undefined;

    if (options.status && options.status.trim().length > 0) {
      const statusCheck = ScreeningStatusFilterSchema.safeParse(options.status.trim().toUpperCase());
      if (!statusCheck.success) {
        throw new DomainError("VALIDATION_ERROR", "Invalid status filter value.", 400, {
          status: options.status,
        });
      }
      parsedStatus = statusCheck.data;
    }

    const search =
      options.search && options.search.trim().length > 0 ? options.search.trim() : undefined;

    return this.repository.listByTenant(tenantId, clampedLimit, {
      status: parsedStatus,
      search,
    });
  }

  async getById(tenantId: string, id: string): Promise<PstnWhatsappScreeningRow> {
    const parsed = DeletePstnWhatsappScreeningSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid screening record ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Screening record '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: PstnWhatsappScreeningContext, rawInput: unknown): Promise<{
    data: PstnWhatsappScreeningRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdatePstnWhatsappScreeningSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid PSTN/WhatsApp screening update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Screening record '${parsed.data.id}' not found.`, 404);
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded || existing.payload_json.turnLatencyMs >= LATENCY_SLA_MS
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const nextRelayMode: PstnWhatsappScreeningPayload["relayMode"] = nextDegraded
      ? "ASYNC_VOICEMAIL_FALLBACK"
      : "REALTIME_VOICE_FIRST";

    const updatedPayload: PstnWhatsappScreeningPayload = {
      ...existing.payload_json,
      relayMode: nextRelayMode,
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
    const parsed = DeletePstnWhatsappScreeningSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid screening record ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Screening record '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
