import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
import {
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  buildCloudEvent,
  computeSha256Hex,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../shared/production_kernel";
import {
  evaluateReadinessScorecard,
  updateReadinessScorecard,
} from "./candidate_readiness_scorecards_adapter";
import {
  CreateReadinessScorecardSchema,
  DeleteReadinessScorecardSchema,
  UpdateReadinessScorecardSchema,
  type ReadinessScorecardPayload,
} from "./candidate_readiness_scorecards_schema";

export const READINESS_SCORECARD_FEATURE_ID = "R04-F08";
export const READINESS_SCORECARD_EVENT_TYPE =
  "com.vitatalent.r04.candidate_readiness_scorecards.v1";
export const READINESS_SCORECARD_EVENT_SOURCE =
  "/rj-interview/r04/candidate-readiness-scorecards";

export interface CandidateReadinessScorecardsServiceDeps {
  repository: CoreStateRepository<ReadinessScorecardPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface ScorecardCreateResult {
  data: CoreStateRow<ReadinessScorecardPayload>;
  event: CloudEventEnvelope<ReadinessScorecardPayload>;
  replayed: boolean;
}

export interface ScorecardUpdateResult {
  data: CoreStateRow<ReadinessScorecardPayload>;
  event: CloudEventEnvelope<ReadinessScorecardPayload>;
}

export interface ScorecardDeleteResult {
  deleted: true;
  id: string;
}

export class CandidateReadinessScorecardsService {
  private readonly repository: CoreStateRepository<ReadinessScorecardPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CandidateReadinessScorecardsServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string, cost = 1): void {
    const decision = this.rateLimiter.consume(tenantId, cost);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Per-tenant rate limit exceeded for Candidate Readiness Scorecards.",
        429,
        {
          retryAfterSeconds: decision.retryAfterSeconds,
          remaining: decision.remaining,
        },
      );
    }
  }

  private computeRowAuditChecksum(input: {
    id: string;
    tenantId: string;
    actorId: string;
    version: number;
    status: CoreExecutionStatus;
    payload: ReadinessScorecardPayload;
  }): string {
    return computeSha256Hex({
      featureId: READINESS_SCORECARD_FEATURE_ID,
      id: input.id,
      tenantId: input.tenantId,
      actorId: input.actorId,
      version: input.version,
      status: input.status,
      payload: input.payload,
    });
  }

  private buildScorecardEvent(
    row: CoreStateRow<ReadinessScorecardPayload>,
  ): CloudEventEnvelope<ReadinessScorecardPayload> {
    return buildCloudEvent({
      source: READINESS_SCORECARD_EVENT_SOURCE,
      type: READINESS_SCORECARD_EVENT_TYPE,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: row.payload_json,
    });
  }

  async createScorecard(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
    idempotencyKey: string,
  ): Promise<ScorecardCreateResult> {
    this.enforceRateLimit(principal.tenantId, 1);

    const normalizedKey = idempotencyKey.trim();
    if (!normalizedKey || normalizedKey.length > 128) {
      throw new DomainError(
        "INVALID_IDEMPOTENCY_KEY",
        "Idempotency key must be a non-empty string up to 128 characters.",
        400,
      );
    }

    const parsed = CreateReadinessScorecardSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid candidate readiness scorecard creation payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findByIdempotencyKey(
      principal.tenantId,
      normalizedKey,
    );
    if (existing) {
      return {
        data: existing,
        event: this.buildScorecardEvent(existing),
        replayed: true,
      };
    }

    const circuitOpen = this.circuitBreaker.isOpen(principal.tenantId);
    const degradedMode = Boolean(parsed.data.simulateDegraded) || circuitOpen;
    const fallbackReason = parsed.data.simulateDegraded
      ? "SIMULATED_DEGRADED_MODE"
      : circuitOpen
        ? "CIRCUIT_BREAKER_OPEN"
        : undefined;

    const payload = evaluateReadinessScorecard(
      parsed.data,
      degradedMode,
      fallbackReason,
    );

    if (!degradedMode) {
      this.circuitBreaker.recordSuccess(principal.tenantId);
    }

    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const id = crypto.randomUUID();
    const auditChecksum = this.computeRowAuditChecksum({
      id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      version: 1,
      status,
      payload,
    });

    const created = await this.repository.insert({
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
      feature_id: READINESS_SCORECARD_FEATURE_ID,
      resource_id: created.id,
      units_consumed: Math.max(1, payload.dimensions.length),
      event_type: READINESS_SCORECARD_EVENT_TYPE,
      audit_checksum: created.audit_checksum,
    });

    return {
      data: created,
      event: this.buildScorecardEvent(created),
      replayed: false,
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
  ): Promise<CoreStateRow<ReadinessScorecardPayload>[]> {
    this.enforceRateLimit(principal.tenantId, 1);
    const safeLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(Math.max(1, Math.trunc(limit)), 100)
        : 50;
    return this.repository.listByTenant(principal.tenantId, safeLimit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<ReadinessScorecardPayload>> {
    this.enforceRateLimit(principal.tenantId, 1);

    const parsed = DeleteReadinessScorecardSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Scorecard id must be a valid UUID.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const row = await this.repository.findById(principal.tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Candidate readiness scorecard '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async updateScorecard(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
  ): Promise<ScorecardUpdateResult> {
    this.enforceRateLimit(principal.tenantId, 1);

    const parsed = UpdateReadinessScorecardSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid candidate readiness scorecard update payload.",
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
        `Candidate readiness scorecard '${parsed.data.id}' not found.`,
        404,
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${parsed.data.expectedVersion}, actual version ${existing.version}.`,
        409,
        {
          expectedVersion: parsed.data.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const circuitOpen = this.circuitBreaker.isOpen(principal.tenantId);
    const degradedMode = Boolean(parsed.data.simulateDegraded) || circuitOpen;
    const fallbackReason = parsed.data.simulateDegraded
      ? "SIMULATED_DEGRADED_MODE"
      : circuitOpen
        ? "CIRCUIT_BREAKER_OPEN"
        : undefined;

    const updatedPayload = updateReadinessScorecard(
      existing.payload_json,
      parsed.data,
      degradedMode,
      fallbackReason,
    );

    if (!degradedMode) {
      this.circuitBreaker.recordSuccess(principal.tenantId);
    }

    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const nextVersion = parsed.data.expectedVersion + 1;
    const auditChecksum = this.computeRowAuditChecksum({
      id: existing.id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      version: nextVersion,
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
        `Optimistic lock conflict while updating scorecard '${parsed.data.id}'.`,
        409,
        { expectedVersion: parsed.data.expectedVersion },
      );
    }

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: READINESS_SCORECARD_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: Math.max(1, updatedPayload.dimensions.length),
      event_type: READINESS_SCORECARD_EVENT_TYPE,
      audit_checksum: updated.audit_checksum,
    });

    return {
      data: updated,
      event: this.buildScorecardEvent(updated),
    };
  }

  async remove(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<ScorecardDeleteResult> {
    this.enforceRateLimit(principal.tenantId, 1);

    const parsed = DeleteReadinessScorecardSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Scorecard id must be a valid UUID.",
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
        `Candidate readiness scorecard '${parsed.data.id}' not found.`,
        404,
      );
    }

    const deletionAuditChecksum = computeSha256Hex({
      featureId: READINESS_SCORECARD_FEATURE_ID,
      action: "DELETE",
      id: parsed.data.id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
    });

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: READINESS_SCORECARD_FEATURE_ID,
      resource_id: parsed.data.id,
      units_consumed: 1,
      event_type: READINESS_SCORECARD_EVENT_TYPE,
      audit_checksum: deletionAuditChecksum,
    });

    return {
      deleted: true,
      id: parsed.data.id,
    };
  }
}
