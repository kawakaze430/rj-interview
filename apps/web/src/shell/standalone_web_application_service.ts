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
} from "../../../../core/shared/production_kernel";
import {
  buildStandaloneWebAppPayload,
  computeOnboardingProgressPct,
  computeWithinWebVitalsSla,
  createStandaloneWebAppSupabaseRepository,
  resolveShellMode,
} from "./standalone_web_application_adapter";
import {
  CreateStandaloneWebAppSessionSchema,
  DeleteStandaloneWebAppSessionSchema,
  STANDALONE_WEB_APP_EVENT_SOURCE,
  STANDALONE_WEB_APP_EVENT_TYPE,
  STANDALONE_WEB_APP_FEATURE_ID,
  UpdateStandaloneWebAppSessionSchema,
  type StandaloneWebAppPayload,
  type StandaloneWebAppRow,
} from "./standalone_web_application_schema";

export interface StandaloneWebAppContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface StandaloneWebAppServiceDeps {
  repository?: CoreStateRepository<StandaloneWebAppPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class StandaloneWebAppService {
  readonly feature_id = STANDALONE_WEB_APP_FEATURE_ID;
  readonly event_type = STANDALONE_WEB_APP_EVENT_TYPE;

  private readonly repository: CoreStateRepository<StandaloneWebAppPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: StandaloneWebAppServiceDeps = {}) {
    this.repository = deps.repository ?? createStandaloneWebAppSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for standalone web application shell operations.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: StandaloneWebAppRow,
    action: "BOOTSTRAPPED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: STANDALONE_WEB_APP_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        activeRoute: row.payload_json.activeRoute,
        theme: row.payload_json.theme,
        shellMode: row.payload_json.shellMode,
        standaloneGuaranteed: row.payload_json.standaloneGuaranteed,
        withinWebVitalsSla: row.payload_json.withinWebVitalsSla,
        onboardingProgressPct: row.payload_json.onboardingProgressPct,
        sessionDigestSha256: row.payload_json.sessionDigestSha256,
        version: row.version,
      },
    });
  }

  async bootstrap(ctx: StandaloneWebAppContext, rawInput: unknown): Promise<{
    data: StandaloneWebAppRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateStandaloneWebAppSessionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone web application session payload.",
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

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      idempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        event: this.makeEvent(existing, "REPLAYED"),
        replayed: true,
      };
    }

    const degraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildStandaloneWebAppPayload(parsed.data, ctx.tenantId, degraded);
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

    return { data: row, event: this.makeEvent(row, "BOOTSTRAPPED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<StandaloneWebAppRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<StandaloneWebAppRow> {
    const parsed = DeleteStandaloneWebAppSessionSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone web application session ID.",
        400,
      );
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Standalone web application session '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: StandaloneWebAppContext, rawInput: unknown): Promise<{
    data: StandaloneWebAppRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateStandaloneWebAppSessionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone web application update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Standalone web application session '${parsed.data.id}' not found.`,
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
        ? parsed.data.simulateDegraded || this.circuitBreaker.isOpen(ctx.tenantId)
        : existing.payload_json.degradedMode || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded === true) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (parsed.data.simulateDegraded === false && !this.circuitBreaker.isOpen(ctx.tenantId)) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const nextActiveRoute = parsed.data.activeRoute ?? existing.payload_json.activeRoute;
    const nextTheme = parsed.data.theme ?? existing.payload_json.theme;
    const nextCommandPaletteEnabled =
      parsed.data.commandPaletteEnabled ?? existing.payload_json.commandPaletteEnabled;
    const nextSteps =
      parsed.data.onboardingCompletedSteps !== undefined
        ? [...new Set(parsed.data.onboardingCompletedSteps)].sort((a, b) =>
            a.localeCompare(b),
          )
        : existing.payload_json.onboardingCompletedSteps;
    const nextFeatureFlags =
      parsed.data.featureFlags !== undefined
        ? Object.fromEntries(
            Object.entries(parsed.data.featureFlags).sort(([a], [b]) =>
              a.localeCompare(b),
            ),
          )
        : existing.payload_json.featureFlags;
    const nextVitals = parsed.data.coreWebVitals ?? existing.payload_json.coreWebVitals;
    const nextViolations =
      parsed.data.wcagCriticalViolations ?? existing.payload_json.wcagCriticalViolations;
    const nextShellMode = resolveShellMode(nextDegraded);

    const sessionDigestSha256 = computeSha256Hex({
      tenantId: ctx.tenantId,
      activeRoute: nextActiveRoute,
      theme: nextTheme,
      commandPaletteEnabled: nextCommandPaletteEnabled,
      onboardingCompletedSteps: nextSteps,
      featureFlags: nextFeatureFlags,
      coreWebVitals: nextVitals,
      wcagCriticalViolations: nextViolations,
      shellMode: nextShellMode,
    });

    const updatedPayload: StandaloneWebAppPayload = {
      activeRoute: nextActiveRoute,
      theme: nextTheme,
      commandPaletteEnabled: nextCommandPaletteEnabled,
      onboardingCompletedSteps: nextSteps,
      onboardingProgressPct: computeOnboardingProgressPct(nextSteps),
      featureFlags: nextFeatureFlags,
      coreWebVitals: nextVitals,
      wcagCriticalViolations: nextViolations,
      withinWebVitalsSla: computeWithinWebVitalsSla(nextVitals, nextViolations),
      standaloneGuaranteed: true,
      shellMode: nextShellMode,
      degradedMode: nextDegraded,
      sessionDigestSha256,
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
    const parsed = DeleteStandaloneWebAppSessionSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid standalone web application session ID.",
        400,
      );
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Standalone web application session '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
