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
} from "../shared/production_kernel";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
import {
  advanceBehavioralProbes,
  planBehavioralProbes,
} from "./behavioral_follow_up_probing_adapter";
import {
  CreateBehavioralProbingSchema,
  DeleteBehavioralProbingSchema,
  UpdateBehavioralProbingSchema,
  type BehavioralProbingPayload,
} from "./behavioral_follow_up_probing_schema";

export const BEHAVIORAL_PROBING_FEATURE_ID = "R04-F06";
export const BEHAVIORAL_PROBING_EVENT_TYPE =
  "com.vitatalent.r04.behavioral_follow_up_probing.v1";
export const BEHAVIORAL_PROBING_EVENT_SOURCE =
  "/rj-interview/v2/behavioral-follow-up-probing";

export interface BehavioralFollowUpProbingServiceDeps {
  repository: CoreStateRepository<BehavioralProbingPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface CreateBehavioralProbingResult {
  row: CoreStateRow<BehavioralProbingPayload>;
  event: CloudEventEnvelope<BehavioralProbingPayload>;
  replayed: boolean;
}

export interface AdvanceBehavioralProbingResult {
  row: CoreStateRow<BehavioralProbingPayload>;
  event: CloudEventEnvelope<BehavioralProbingPayload>;
}

export class BehavioralFollowUpProbingService {
  private readonly repository: CoreStateRepository<BehavioralProbingPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: BehavioralFollowUpProbingServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Per-tenant rate limit exceeded for behavioral follow-up probing.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  private resolveDegradedState(
    tenantId: string,
    simulateDegraded?: boolean,
  ): { degradedMode: boolean; fallbackReason?: string } {
    if (simulateDegraded) {
      return {
        degradedMode: true,
        fallbackReason: "SIMULATED_DEGRADED_MODE",
      };
    }
    if (this.circuitBreaker.isOpen(tenantId)) {
      return {
        degradedMode: true,
        fallbackReason: "TENANT_CIRCUIT_BREAKER_OPEN",
      };
    }
    return { degradedMode: false };
  }

  async createPlan(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
    idempotencyKey?: string,
  ): Promise<CreateBehavioralProbingResult> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = CreateBehavioralProbingSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid behavioral follow-up probing input.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const input = parsed.data;
    const trimmedKey = idempotencyKey?.trim();
    const resolvedIdempotencyKey =
      trimmedKey && trimmedKey.length > 0
        ? trimmedKey
        : computeSha256Hex({
            featureId: BEHAVIORAL_PROBING_FEATURE_ID,
            tenantId: principal.tenantId,
            sessionId: input.sessionId,
            competency: input.competency,
            candidateAnswer: input.candidateAnswer,
          });

    const existing = await this.repository.findByIdempotencyKey(
      principal.tenantId,
      resolvedIdempotencyKey,
    );
    if (existing) {
      const event = buildCloudEvent<BehavioralProbingPayload>({
        source: BEHAVIORAL_PROBING_EVENT_SOURCE,
        type: BEHAVIORAL_PROBING_EVENT_TYPE,
        subject: existing.id,
        tenantId: principal.tenantId,
        auditChecksum: existing.audit_checksum,
        data: existing.payload_json,
      });
      return { row: existing, event, replayed: true };
    }

    const { degradedMode, fallbackReason } = this.resolveDegradedState(
      principal.tenantId,
      input.simulateDegraded,
    );

    const payload = planBehavioralProbes(input, degradedMode, fallbackReason);
    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      featureId: BEHAVIORAL_PROBING_FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      id,
      idempotencyKey: resolvedIdempotencyKey,
      status,
      payload,
    });

    let inserted: CoreStateRow<BehavioralProbingPayload>;
    try {
      inserted = await this.repository.insert({
        id,
        tenant_id: principal.tenantId,
        actor_id: principal.actorId,
        idempotency_key: resolvedIdempotencyKey,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });
      if (!degradedMode) {
        this.circuitBreaker.recordSuccess(principal.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(principal.tenantId);
      throw error;
    }

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: BEHAVIORAL_PROBING_FEATURE_ID,
      resource_id: inserted.id,
      units_consumed: Math.max(1, payload.plan.rankedProbes.length),
      event_type: BEHAVIORAL_PROBING_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent<BehavioralProbingPayload>({
      source: BEHAVIORAL_PROBING_EVENT_SOURCE,
      type: BEHAVIORAL_PROBING_EVENT_TYPE,
      subject: inserted.id,
      tenantId: principal.tenantId,
      auditChecksum,
      data: inserted.payload_json,
    });

    return { row: inserted, event, replayed: false };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
  ): Promise<CoreStateRow<BehavioralProbingPayload>[]> {
    this.enforceRateLimit(principal.tenantId);
    const safeLimit = Number.isFinite(limit)
      ? Math.min(Math.max(1, Math.trunc(limit)), 100)
      : 50;
    return this.repository.listByTenant(principal.tenantId, safeLimit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<BehavioralProbingPayload>> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = DeleteBehavioralProbingSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid behavioral probing plan identifier.",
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
        "Behavioral follow-up probing plan not found.",
        404,
      );
    }
    return row;
  }

  async advancePlan(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
  ): Promise<AdvanceBehavioralProbingResult> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = UpdateBehavioralProbingSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid behavioral follow-up probing update input.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const input = parsed.data;
    const existing = await this.repository.findById(
      principal.tenantId,
      input.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Behavioral follow-up probing plan not found.",
        404,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, but current version is ${existing.version}.`,
        409,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const { degradedMode, fallbackReason } = this.resolveDegradedState(
      principal.tenantId,
      input.simulateDegraded,
    );

    const updatedPayload = advanceBehavioralProbes(
      existing.payload_json,
      input,
      degradedMode,
      fallbackReason,
    );
    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      featureId: BEHAVIORAL_PROBING_FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      id: existing.id,
      version: input.expectedVersion + 1,
      status,
      payload: updatedPayload,
    });

    let updated: CoreStateRow<BehavioralProbingPayload> | null;
    try {
      updated = await this.repository.updateWithOptimisticLock({
        tenantId: principal.tenantId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status,
        payload_json: updatedPayload,
        audit_checksum: auditChecksum,
      });
      if (!degradedMode) {
        this.circuitBreaker.recordSuccess(principal.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(principal.tenantId);
      throw error;
    }

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Behavioral follow-up probing plan was modified concurrently.",
        409,
        { expectedVersion: input.expectedVersion },
      );
    }

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: BEHAVIORAL_PROBING_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: Math.max(1, updatedPayload.plan.rankedProbes.length),
      event_type: BEHAVIORAL_PROBING_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent<BehavioralProbingPayload>({
      source: BEHAVIORAL_PROBING_EVENT_SOURCE,
      type: BEHAVIORAL_PROBING_EVENT_TYPE,
      subject: updated.id,
      tenantId: principal.tenantId,
      auditChecksum,
      data: updated.payload_json,
    });

    return { row: updated, event };
  }

  async remove(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<{ deleted: true; id: string }> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = DeleteBehavioralProbingSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid behavioral probing plan identifier.",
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
        "Behavioral follow-up probing plan not found.",
        404,
      );
    }

    const auditChecksum = computeSha256Hex({
      featureId: BEHAVIORAL_PROBING_FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      id: parsed.data.id,
      action: "DELETE",
    });

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: BEHAVIORAL_PROBING_FEATURE_ID,
      resource_id: parsed.data.id,
      units_consumed: 1,
      event_type: `${BEHAVIORAL_PROBING_EVENT_TYPE}.deleted`,
      audit_checksum: auditChecksum,
    });

    return { deleted: true, id: parsed.data.id };
  }
}
