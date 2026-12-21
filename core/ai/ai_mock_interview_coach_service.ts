import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "@/lib/server-auth-guard";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreStateRepository,
  type CoreStateRow,
} from "../shared/production_kernel";
import {
  advanceMockCoachPlan,
  compileMockCoachPlan,
} from "./ai_mock_interview_coach_adapter";
import type {
  CreateMockCoachInput,
  MockCoachPayload,
  UpdateMockCoachInput,
} from "./ai_mock_interview_coach_schema";

export const F01_EVENT_TYPE = "com.vitatalent.r04.ai_mock_interview_coach.v1";

export interface MockCoachExecutionResult {
  record: CoreStateRow<MockCoachPayload>;
  event: CloudEventEnvelope<MockCoachPayload>;
  replayed: boolean;
}

function versionConflict(expectedVersion: number): DomainError {
  return new DomainError(
    "VERSION_CONFLICT",
    `Optimistic lock conflict: expected version ${expectedVersion}.`,
    409,
  );
}

export class AiMockInterviewCoachService {
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(
    private readonly deps: {
      repository: CoreStateRepository<MockCoachPayload>;
      circuitBreaker?: TenantCircuitBreaker;
      rateLimiter?: TenantTokenBucketLimiter;
    },
  ) {
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async createSession(
    principal: AuthenticatedPrincipal,
    input: CreateMockCoachInput,
    idempotencyKey: string,
  ): Promise<MockCoachExecutionResult> {
    const rate = this.rateLimiter.consume(principal.tenantId);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for AI Mock Interview Coach.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }

    const createRequestFingerprint = computeSha256Hex(input);
    const existing = await this.deps.repository.findByIdempotencyKey(
      principal.tenantId,
      idempotencyKey,
    );
    if (existing) {
      if (
        existing.actor_id !== principal.actorId ||
        (existing.payload_json.createRequestFingerprint !== undefined &&
          existing.payload_json.createRequestFingerprint !== createRequestFingerprint)
      ) {
        throw new DomainError(
          "IDEMPOTENCY_CONFLICT",
          "The idempotency key is already in use for a different request.",
          409,
        );
      }
      return {
        record: existing,
        event: buildCloudEvent({
          source: "/api/v2/rj_interview/ai-mock-interview-coach",
          type: F01_EVENT_TYPE,
          subject: existing.id,
          tenantId: principal.tenantId,
          auditChecksum: existing.audit_checksum,
          data: existing.payload_json,
        }),
        replayed: true,
      };
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const fallbackReason = degraded
      ? "SES-2 deterministic state-machine fallback active"
      : undefined;

    const payload: MockCoachPayload = {
      ...compileMockCoachPlan(input, degraded, fallbackReason),
      createRequestFingerprint,
    };
    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: principal.tenantId,
      idempotencyKey,
      payload,
    });

    const record = await this.deps.repository.insert({
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: idempotencyKey,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.deps.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: "R04-F01",
      resource_id: record.id,
      units_consumed: 1,
      event_type: F01_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    return {
      record,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/ai-mock-interview-coach",
        type: F01_EVENT_TYPE,
        subject: record.id,
        tenantId: principal.tenantId,
        auditChecksum,
        data: record.payload_json,
      }),
      replayed: false,
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
  ): Promise<CoreStateRow<MockCoachPayload>[]> {
    return this.deps.repository.listByTenant(principal.tenantId, limit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<MockCoachPayload>> {
    const row = await this.deps.repository.findById(principal.tenantId, id);
    if (!row) {
      throw new DomainError("NOT_FOUND", "Mock interview coach session not found.", 404);
    }
    return row;
  }

  async advanceCheckpoint(
    principal: AuthenticatedPrincipal,
    input: UpdateMockCoachInput,
  ): Promise<MockCoachExecutionResult> {
    const existing = await this.deps.repository.findById(principal.tenantId, input.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", "Mock interview coach session not found.", 404);
    }

    if (existing.version !== input.expectedVersion) {
      throw versionConflict(input.expectedVersion);
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const nextPayload = advanceMockCoachPlan(
      existing.payload_json,
      input,
      degraded,
      degraded ? "SES-2 deterministic state-machine fallback active" : undefined,
    );
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: principal.tenantId,
      prevChecksum: existing.audit_checksum,
      version: input.expectedVersion + 1,
      payload: nextPayload,
    });

    const updated = await this.deps.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw versionConflict(input.expectedVersion);
    }

    return {
      record: updated,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/ai-mock-interview-coach",
        type: F01_EVENT_TYPE,
        subject: updated.id,
        tenantId: principal.tenantId,
        auditChecksum,
        data: updated.payload_json,
      }),
      replayed: false,
    };
  }

  async remove(principal: AuthenticatedPrincipal, id: string): Promise<void> {
    const deleted = await this.deps.repository.deleteById(principal.tenantId, id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", "Mock interview coach session not found.", 404);
    }
  }
}
