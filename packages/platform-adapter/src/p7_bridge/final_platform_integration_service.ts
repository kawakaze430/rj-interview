import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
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
  buildPlatformIntegrationPayload,
  createPlatformIntegrationSupabaseRepository,
  hashZedToken,
  normalizeParticipatingRepos,
} from "./final_platform_integration_adapter";
import {
  CreatePlatformIntegrationSchema,
  DeletePlatformIntegrationSchema,
  HOP_OVERHEAD_SLA_MS,
  PLATFORM_INTEGRATION_EVENT_SOURCE,
  PLATFORM_INTEGRATION_EVENT_TYPE,
  PLATFORM_INTEGRATION_FEATURE_ID,
  UpdatePlatformIntegrationSchema,
  type PlatformIntegrationPayload,
  type PlatformIntegrationRow,
} from "./final_platform_integration_schema";

export interface PlatformIntegrationContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface PlatformIntegrationServiceDeps {
  repository?: CoreStateRepository<PlatformIntegrationPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class PlatformIntegrationService {
  readonly feature_id = PLATFORM_INTEGRATION_FEATURE_ID;
  readonly event_type = PLATFORM_INTEGRATION_EVENT_TYPE;

  private readonly repository: CoreStateRepository<PlatformIntegrationPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: PlatformIntegrationServiceDeps = {}) {
    this.repository = deps.repository ?? createPlatformIntegrationSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for platform integration binding.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: PlatformIntegrationRow,
    action: "BOUND" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: PLATFORM_INTEGRATION_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        platformId: row.payload_json.platformId,
        workflowTrack: row.payload_json.workflowTrack,
        participatingRepos: row.payload_json.participatingRepos,
        bindingStatus: row.payload_json.bindingStatus,
        fallbackReason: row.payload_json.fallbackReason,
        standaloneFallbackReady: row.payload_json.standaloneFallbackReady,
        sdkHopLatencyMs: row.payload_json.sdkHopLatencyMs,
        withinHopOverheadSla: row.payload_json.withinHopOverheadSla,
        traceId: row.payload_json.traceId,
        version: row.version,
      },
    });
  }

  async bind(
    ctx: PlatformIntegrationContext,
    rawInput: unknown,
  ): Promise<{
    data: PlatformIntegrationRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreatePlatformIntegrationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid platform integration payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const sanitizedForKey = {
      platformId: parsed.data.platformId,
      participatingRepos: normalizeParticipatingRepos(parsed.data.participatingRepos),
      workflowTrack: parsed.data.workflowTrack,
      zedTokenHash: hashZedToken(parsed.data.zedToken),
      oidcIssuer: parsed.data.oidcIssuer,
      simulatePeerOutage: Boolean(parsed.data.simulatePeerOutage),
      simulateDegraded: Boolean(parsed.data.simulateDegraded),
    };

    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            input: sanitizedForKey,
          });

    const existing = await this.repository.findByIdempotencyKey(ctx.tenantId, idempotencyKey);
    if (existing) {
      return { data: existing, event: this.makeEvent(existing, "REPLAYED"), replayed: true };
    }

    const simulateFault =
      Boolean(parsed.data.simulateDegraded) || Boolean(parsed.data.simulatePeerOutage);
    const degraded = simulateFault || this.circuitBreaker.isOpen(ctx.tenantId);
    if (simulateFault) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildPlatformIntegrationPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.participatingRepos.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "BOUND"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<PlatformIntegrationRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<PlatformIntegrationRow> {
    const parsed = DeletePlatformIntegrationSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid platform integration binding ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Platform integration binding '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(
    ctx: PlatformIntegrationContext,
    rawInput: unknown,
  ): Promise<{
    data: PlatformIntegrationRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdatePlatformIntegrationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid platform integration update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Platform integration binding '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const startedAt = performance.now();

    const simulateFaultRequested =
      parsed.data.simulateDegraded !== undefined || parsed.data.simulatePeerOutage !== undefined;
    const nextDegraded = simulateFaultRequested
      ? Boolean(parsed.data.simulateDegraded) || Boolean(parsed.data.simulatePeerOutage)
      : existing.payload_json.degradedMode;

    if (simulateFaultRequested) {
      if (nextDegraded) {
        this.circuitBreaker.recordFailure(ctx.tenantId);
      } else {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }
    }

    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const nextRepos = parsed.data.participatingRepos
      ? normalizeParticipatingRepos(parsed.data.participatingRepos)
      : existing.payload_json.participatingRepos;
    const nextWorkflowTrack = parsed.data.workflowTrack ?? existing.payload_json.workflowTrack;
    const nextOidcIssuer = parsed.data.oidcIssuer ?? existing.payload_json.oidcIssuer;
    const nextZedTokenHash =
      parsed.data.zedToken !== undefined
        ? hashZedToken(parsed.data.zedToken)
        : existing.payload_json.zedTokenHash;

    const nextTraceId = computeSha256Hex({
      tenantId: ctx.tenantId,
      platformId: existing.payload_json.platformId,
      participatingRepos: nextRepos,
      workflowTrack: nextWorkflowTrack,
      oidcIssuer: nextOidcIssuer,
      zedTokenHash: nextZedTokenHash,
    }).slice(0, 32);

    const sdkHopLatencyMs = Math.max(0, Number((performance.now() - startedAt).toFixed(3)));

    const updatedPayload: PlatformIntegrationPayload = {
      ...existing.payload_json,
      participatingRepos: nextRepos,
      workflowTrack: nextWorkflowTrack,
      zedTokenHash: nextZedTokenHash,
      oidcIssuer: nextOidcIssuer,
      sdkHopLatencyMs,
      withinHopOverheadSla: sdkHopLatencyMs < HOP_OVERHEAD_SLA_MS,
      standaloneFallbackReady: true,
      bindingStatus: nextDegraded ? "STANDALONE_FALLBACK" : "BOUND_ACTIVE",
      fallbackReason: nextDegraded ? "OWNxx_PROVIDER_UNAVAILABLE" : null,
      traceId: nextTraceId,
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
    const parsed = DeletePlatformIntegrationSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid platform integration binding ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Platform integration binding '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
