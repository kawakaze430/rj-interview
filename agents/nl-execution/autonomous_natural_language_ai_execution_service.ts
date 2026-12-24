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
  buildAutonomousNlExecutionPayload,
  createAutonomousNlExecutionSupabaseRepository,
} from "./autonomous_natural_language_ai_execution_adapter";
import {
  AUTONOMOUS_NL_EXECUTION_EVENT_TYPE,
  AUTONOMOUS_NL_EXECUTION_FEATURE_ID,
  CreateAutonomousNlExecutionSchema,
  UpdateAutonomousNlExecutionSchema,
  type AutonomousNlExecutionPayload,
} from "./autonomous_natural_language_ai_execution_schema";

export interface AutonomousNlExecutionContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface AutonomousNlExecutionResult {
  row: CoreStateRow<AutonomousNlExecutionPayload>;
  replayed: boolean;
  event: CloudEventEnvelope<AutonomousNlExecutionPayload>;
}

export class AutonomousNlExecutionService {
  private readonly repository: CoreStateRepository<AutonomousNlExecutionPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(options?: {
    repository?: CoreStateRepository<AutonomousNlExecutionPayload>;
    circuitBreaker?: TenantCircuitBreaker;
    rateLimiter?: TenantTokenBucketLimiter;
  }) {
    this.repository =
      options?.repository ?? createAutonomousNlExecutionSupabaseRepository();
    this.circuitBreaker = options?.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = options?.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async list(
    tenantId: string,
    limit = 50,
    options?: { status?: CoreExecutionStatus; search?: string },
  ): Promise<CoreStateRow<AutonomousNlExecutionPayload>[]> {
    return this.repository.listByTenant(tenantId, limit, options);
  }

  async getById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<AutonomousNlExecutionPayload>> {
    const row = await this.repository.findById(tenantId, id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Execution plan ${id} not found`, 404);
    }
    return row;
  }

  async create(
    rawInput: unknown,
    ctx: AutonomousNlExecutionContext,
  ): Promise<AutonomousNlExecutionResult> {
    if (!this.rateLimiter.consume(ctx.tenantId)) {
      throw new DomainError("RATE_LIMIT_EXCEEDED", "Tenant rate limit exceeded", 429);
    }

    const parsed = CreateAutonomousNlExecutionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400,
      );
    }

    if (parsed.data.allowAutonomousRejection) {
      throw new DomainError(
        "AUTONOMOUS_REJECTION_FORBIDDEN",
        "Autonomous candidate rejection is strictly forbidden; human-in-the-loop review is mandatory.",
        403,
      );
    }

    const idempotencyKey =
      ctx.idempotencyKey?.trim() ||
      computeSha256Hex({
        tenantId: ctx.tenantId,
        featureId: AUTONOMOUS_NL_EXECUTION_FEATURE_ID,
        targetRole: parsed.data.targetRole,
        naturalLanguageBrief: parsed.data.naturalLanguageBrief,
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
          type: AUTONOMOUS_NL_EXECUTION_EVENT_TYPE,
          source: `/tenants/${ctx.tenantId}/agents/nl-execution`,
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

    const payload = buildAutonomousNlExecutionPayload(
      parsed.data,
      ctx.tenantId,
      degradedMode,
    );
    const status: CoreExecutionStatus = payload.degradedMode
      ? "DEGRADED"
      : payload.rubricApprovedByHiringManager
        ? "COMPLETED"
        : "PENDING";

    const id = `nle_${crypto.randomUUID()}`;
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

    if (payload.degradedMode) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: AUTONOMOUS_NL_EXECUTION_FEATURE_ID,
      resource_id: row.id,
      units_consumed: parsed.data.candidateCount,
      event_type: AUTONOMOUS_NL_EXECUTION_EVENT_TYPE,
      audit_checksum: row.audit_checksum,
    });

    return {
      row,
      replayed: false,
      event: buildCloudEvent({
        type: AUTONOMOUS_NL_EXECUTION_EVENT_TYPE,
        source: `/tenants/${ctx.tenantId}/agents/nl-execution`,
        subject: row.id,
        tenantId: ctx.tenantId,
        auditChecksum: row.audit_checksum,
        data: row.payload_json,
      }),
    };
  }

  async update(
    rawInput: unknown,
    ctx: AutonomousNlExecutionContext,
  ): Promise<AutonomousNlExecutionResult> {
    if (!this.rateLimiter.consume(ctx.tenantId)) {
      throw new DomainError("RATE_LIMIT_EXCEEDED", "Tenant rate limit exceeded", 429);
    }

    const parsed = UpdateAutonomousNlExecutionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400,
      );
    }

    if (parsed.data.allowAutonomousRejection) {
      throw new DomainError(
        "AUTONOMOUS_REJECTION_FORBIDDEN",
        "Autonomous candidate rejection is strictly forbidden; human-in-the-loop review is mandatory.",
        403,
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Execution plan ${parsed.data.id} not found`,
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

    const nextApproved =
      parsed.data.approveRubric ?? existing.payload_json.rubricApprovedByHiringManager;
    const nextDegraded =
      parsed.data.simulateDegraded ?? existing.payload_json.degradedMode;
    const nextNotes =
      parsed.data.reviewerNotes ?? existing.payload_json.reviewerNotes;

    const updatedPayload = buildAutonomousNlExecutionPayload(
      {
        naturalLanguageBrief: existing.payload_json.naturalLanguageBrief,
        targetRole: existing.payload_json.targetRole,
        candidateCount: existing.payload_json.candidateCount,
        maxMinutesPerInterview: existing.payload_json.maxMinutesPerInterview,
        budgetCeilingUsd: existing.payload_json.budgetCeilingUsd,
        rubricApprovedByHiringManager: nextApproved,
        humanReviewRequiredForShortlist: true,
        allowAutonomousRejection: false,
        proposedActions: existing.payload_json.proposedActions,
        simulateDegraded: nextDegraded,
      },
      ctx.tenantId,
      nextDegraded,
      nextNotes,
    );

    const status: CoreExecutionStatus = updatedPayload.degradedMode
      ? "DEGRADED"
      : updatedPayload.rubricApprovedByHiringManager
        ? "COMPLETED"
        : "PENDING";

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
      feature_id: AUTONOMOUS_NL_EXECUTION_FEATURE_ID,
      resource_id: row.id,
      units_consumed: 1,
      event_type: AUTONOMOUS_NL_EXECUTION_EVENT_TYPE,
      audit_checksum: row.audit_checksum,
    });

    return {
      row,
      replayed: false,
      event: buildCloudEvent({
        type: AUTONOMOUS_NL_EXECUTION_EVENT_TYPE,
        source: `/tenants/${ctx.tenantId}/agents/nl-execution`,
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
