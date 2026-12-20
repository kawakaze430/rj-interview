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
  buildI18nCompliancePayload,
  computeBundleMetrics,
  createI18nComplianceSupabaseRepository,
} from "./full_i18n_rtl_regional_compliance_pack_adapter";
import {
  CreateI18nComplianceBundleSchema,
  DeleteI18nComplianceBundleSchema,
  I18N_EVENT_SOURCE,
  I18N_EVENT_TYPE,
  I18N_FEATURE_ID,
  UpdateI18nComplianceBundleSchema,
  type I18nCompliancePayload,
  type I18nComplianceRow,
} from "./full_i18n_rtl_regional_compliance_pack_schema";

export interface I18nComplianceContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface I18nComplianceServiceDeps {
  repository?: CoreStateRepository<I18nCompliancePayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class I18nCompliancePackService {
  readonly feature_id = I18N_FEATURE_ID;
  readonly event_type = I18N_EVENT_TYPE;

  private readonly repository: CoreStateRepository<I18nCompliancePayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: I18nComplianceServiceDeps = {}) {
    this.repository = deps.repository ?? createI18nComplianceSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for i18n compliance pack.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: I18nComplianceRow,
    action: "COMPILED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: I18N_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        locale: row.payload_json.locale,
        textDirection: row.payload_json.textDirection,
        bundleMode: row.payload_json.bundleMode,
        bundleDigestSha256: row.payload_json.bundleDigestSha256,
        gzippedBytes: row.payload_json.gzippedBytes,
        withinBundleSizeSla: row.payload_json.withinBundleSizeSla,
        complianceFrameworks: row.payload_json.complianceFrameworks,
        version: row.version,
      },
    });
  }

  async compile(ctx: I18nComplianceContext, rawInput: unknown): Promise<{
    data: I18nComplianceRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateI18nComplianceBundleSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid i18n compliance bundle payload.", 400, {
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

    const circuitOpen = this.circuitBreaker.isOpen(ctx.tenantId);
    const degraded = Boolean(parsed.data.simulateDegraded) || circuitOpen;
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const fallbackReason = degraded
      ? parsed.data.simulateDegraded
        ? "SIMULATED_DEGRADED_MODE"
        : "CIRCUIT_BREAKER_OPEN"
      : null;

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildI18nCompliancePayload(parsed.data, degraded, fallbackReason);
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

    return { data: row, event: this.makeEvent(row, "COMPILED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<I18nComplianceRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<I18nComplianceRow> {
    const parsed = DeleteI18nComplianceBundleSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid i18n bundle ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `i18n bundle '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: I18nComplianceContext, rawInput: unknown): Promise<{
    data: I18nComplianceRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateI18nComplianceBundleSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid i18n bundle update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `i18n bundle '${parsed.data.id}' not found.`, 404);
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
    const nextMessages = parsed.data.messages ?? existing.payload_json.messages;
    const nextMetrics = parsed.data.messages
      ? computeBundleMetrics(existing.payload_json.locale, nextMessages)
      : {
          messageCount: existing.payload_json.messageCount,
          extractedPlaceholders: existing.payload_json.extractedPlaceholders,
          uniquePlaceholderCount: existing.payload_json.uniquePlaceholderCount,
          bundleDigestSha256: existing.payload_json.bundleDigestSha256,
          gzippedBytes: existing.payload_json.gzippedBytes,
          withinBundleSizeSla: existing.payload_json.withinBundleSizeSla,
        };

    const nextFrameworks = parsed.data.complianceFrameworks
      ? Array.from(new Set(parsed.data.complianceFrameworks))
      : existing.payload_json.complianceFrameworks;

    const updatedPayload: I18nCompliancePayload = {
      ...existing.payload_json,
      bundleMode: nextDegraded ? "DEFAULT_EN_FALLBACK" : "ACTIVE_OVERRIDE",
      messages: nextMessages,
      messageCount: nextMetrics.messageCount,
      extractedPlaceholders: nextMetrics.extractedPlaceholders,
      uniquePlaceholderCount: nextMetrics.uniquePlaceholderCount,
      bundleDigestSha256: nextMetrics.bundleDigestSha256,
      gzippedBytes: nextMetrics.gzippedBytes,
      withinBundleSizeSla: nextMetrics.withinBundleSizeSla,
      complianceFrameworks: nextFrameworks,
      degradedMode: nextDegraded,
      fallback: nextDegraded
        ? {
            fallbackLocale: "en",
            fallbackReason:
              parsed.data.simulateDegraded === true
                ? "SIMULATED_DEGRADED_MODE"
                : existing.payload_json.fallback?.fallbackReason ?? "DEGRADED_CIRCUIT_FALLBACK",
          }
        : null,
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
    const parsed = DeleteI18nComplianceBundleSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid i18n bundle ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `i18n bundle '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
