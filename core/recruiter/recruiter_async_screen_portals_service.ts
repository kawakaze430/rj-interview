import crypto from "node:crypto";
import type {
  CloudEventEnvelope,
  CoreExecutionStatus,
  CoreStateRepository,
  CoreStateRow,
} from "../shared/production_kernel";
import {
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  buildCloudEvent,
  computeSha256Hex,
} from "../shared/production_kernel";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
import {
  buildAsyncPortalPayload,
  updateAsyncPortalPayload,
} from "./recruiter_async_screen_portals_adapter";
import type { AsyncPortalPayload } from "./recruiter_async_screen_portals_schema";
import {
  CreateAsyncPortalSchema,
  DeleteAsyncPortalSchema,
  UpdateAsyncPortalSchema,
} from "./recruiter_async_screen_portals_schema";

export const ASYNC_PORTAL_EVENT_TYPE =
  "com.vitatalent.r04.recruiter_async_screen_portals.v1";
export const ASYNC_PORTAL_FEATURE_ID = "R04-F07";
export const ASYNC_PORTAL_SOURCE =
  "/api/v2/rj_interview/recruiter-async-screen-portals";

export interface RecruiterAsyncScreenPortalsServiceDeps {
  repository: CoreStateRepository<AsyncPortalPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface CreateAsyncPortalResult {
  data: CoreStateRow<AsyncPortalPayload>;
  event: CloudEventEnvelope<CoreStateRow<AsyncPortalPayload>>;
  replayed: boolean;
}

export interface UpdateAsyncPortalResult {
  data: CoreStateRow<AsyncPortalPayload>;
  event: CloudEventEnvelope<CoreStateRow<AsyncPortalPayload>>;
}

export interface DeleteAsyncPortalResult {
  deleted: true;
  id: string;
}

function buildTargetBreakerKey(
  tenantId: string,
  targetWebhookUrl?: string | null,
): string {
  if (!targetWebhookUrl) {
    return tenantId;
  }
  try {
    const parsed = new URL(targetWebhookUrl);
    return `${tenantId}:${parsed.host.toLowerCase()}`;
  } catch {
    return tenantId;
  }
}

export class RecruiterAsyncScreenPortalsService {
  private readonly repository: CoreStateRepository<AsyncPortalPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: RecruiterAsyncScreenPortalsServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for async screen portals.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  private evaluateCircuitState(
    tenantId: string,
    targetWebhookUrl: string | null | undefined,
    simulateDegraded: boolean | undefined,
  ): { degradedMode: boolean; fallbackReason?: string } {
    const targetKey = buildTargetBreakerKey(tenantId, targetWebhookUrl);

    if (simulateDegraded) {
      this.circuitBreaker.recordFailure(targetKey);
      return {
        degradedMode: true,
        fallbackReason:
          "Simulated degraded mode requested; webhook delivery deferred to retry queue.",
      };
    }

    if (
      this.circuitBreaker.isOpen(tenantId) ||
      (targetKey !== tenantId && this.circuitBreaker.isOpen(targetKey))
    ) {
      return {
        degradedMode: true,
        fallbackReason:
          "Circuit breaker is open for tenant/target webhook; delivery queued with backoff.",
      };
    }

    this.circuitBreaker.recordSuccess(targetKey);
    return { degradedMode: false };
  }

  async createPortal(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
    idempotencyKey: string,
  ): Promise<CreateAsyncPortalResult> {
    this.enforceRateLimit(principal.tenantId);

    const normalizedKey = idempotencyKey.trim();
    if (normalizedKey.length === 0 || normalizedKey.length > 256) {
      throw new DomainError(
        "INVALID_IDEMPOTENCY_KEY",
        "Idempotency key must be between 1 and 256 characters.",
        400,
      );
    }

    const parsed = CreateAsyncPortalSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid async screen portal creation payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    // Idempotency replay check before any state mutation or usage ledger write.
    const existing = await this.repository.findByIdempotencyKey(
      principal.tenantId,
      normalizedKey,
    );
    if (existing) {
      const replayEvent = buildCloudEvent({
        source: ASYNC_PORTAL_SOURCE,
        type: ASYNC_PORTAL_EVENT_TYPE,
        subject: existing.id,
        tenantId: principal.tenantId,
        auditChecksum: existing.audit_checksum,
        data: existing,
      });
      return {
        data: existing,
        event: replayEvent,
        replayed: true,
      };
    }

    const { degradedMode, fallbackReason } = this.evaluateCircuitState(
      principal.tenantId,
      parsed.data.targetWebhookUrl,
      parsed.data.simulateDegraded,
    );

    const payload = buildAsyncPortalPayload(
      parsed.data,
      degradedMode,
      fallbackReason,
    );
    const id = crypto.randomUUID();
    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: ASYNC_PORTAL_FEATURE_ID,
      idempotency_key: normalizedKey,
      status,
      payload,
    });

    const inserted = await this.repository.insert({
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: normalizedKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: ASYNC_PORTAL_FEATURE_ID,
      resource_id: inserted.id,
      units_consumed: Math.max(1, payload.questionCount),
      event_type: ASYNC_PORTAL_EVENT_TYPE,
      audit_checksum: inserted.audit_checksum,
    });

    const event = buildCloudEvent({
      source: ASYNC_PORTAL_SOURCE,
      type: ASYNC_PORTAL_EVENT_TYPE,
      subject: inserted.id,
      tenantId: principal.tenantId,
      auditChecksum: inserted.audit_checksum,
      data: inserted,
    });

    return {
      data: inserted,
      event,
      replayed: false,
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
  ): Promise<CoreStateRow<AsyncPortalPayload>[]> {
    this.enforceRateLimit(principal.tenantId);
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(1, Math.floor(limit)), 100)
      : 50;
    return this.repository.listByTenant(principal.tenantId, safeLimit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<AsyncPortalPayload>> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = DeleteAsyncPortalSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Portal id must be a valid UUID.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const row = await this.repository.findById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        "Recruiter async screen portal not found.",
        404,
      );
    }

    return row;
  }

  async updatePortal(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
  ): Promise<UpdateAsyncPortalResult> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = UpdateAsyncPortalSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid async screen portal update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Recruiter async screen portal not found.",
        404,
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Async screen portal version mismatch; refresh and retry.",
        409,
        {
          expectedVersion: parsed.data.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const { degradedMode, fallbackReason } = this.evaluateCircuitState(
      principal.tenantId,
      existing.payload_json.targetWebhookUrl,
      parsed.data.simulateDegraded,
    );

    const updatedPayload = updateAsyncPortalPayload(
      existing.payload_json,
      parsed.data,
      degradedMode,
      fallbackReason,
    );
    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: ASYNC_PORTAL_FEATURE_ID,
      version: parsed.data.expectedVersion + 1,
      status,
      payload: updatedPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status,
      payload_json: updatedPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Async screen portal was concurrently modified; refresh and retry.",
        409,
        {
          expectedVersion: parsed.data.expectedVersion,
        },
      );
    }

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: ASYNC_PORTAL_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: ASYNC_PORTAL_EVENT_TYPE,
      audit_checksum: updated.audit_checksum,
    });

    const event = buildCloudEvent({
      source: ASYNC_PORTAL_SOURCE,
      type: ASYNC_PORTAL_EVENT_TYPE,
      subject: updated.id,
      tenantId: principal.tenantId,
      auditChecksum: updated.audit_checksum,
      data: updated,
    });

    return {
      data: updated,
      event,
    };
  }

  async remove(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<DeleteAsyncPortalResult> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = DeleteAsyncPortalSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Portal id must be a valid UUID.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const deleted = await this.repository.deleteById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        "Recruiter async screen portal not found.",
        404,
      );
    }

    return {
      deleted: true,
      id: parsed.data.id,
    };
  }
}
