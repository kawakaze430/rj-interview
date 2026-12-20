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
  buildAutonomousAgentRunPayload,
  buildExecutionTrace,
  computeOptimizationScore,
  createAutonomousAgentSupabaseRepository,
} from "./self_optimizing_autonomous_domain_agent_v2_adapter";
import {
  AGENT_V2_EVENT_SOURCE,
  AGENT_V2_EVENT_TYPE,
  AGENT_V2_FEATURE_ID,
  CreateAutonomousAgentRunSchema,
  DeleteAutonomousAgentRunSchema,
  UpdateAutonomousAgentRunSchema,
  type AutonomousAgentRunPayload,
  type AutonomousAgentRunRow,
  type ExecutionMode,
} from "./self_optimizing_autonomous_domain_agent_v2_schema";

export interface AutonomousAgentV2Context {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface AutonomousAgentV2ServiceDeps {
  repository?: CoreStateRepository<AutonomousAgentRunPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class AutonomousAgentV2Service {
  readonly feature_id = AGENT_V2_FEATURE_ID;
  readonly event_type = AGENT_V2_EVENT_TYPE;

  private readonly repository: CoreStateRepository<AutonomousAgentRunPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: AutonomousAgentV2ServiceDeps = {}) {
    this.repository = deps.repository ?? createAutonomousAgentSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for autonomous domain agent v2.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: AutonomousAgentRunRow,
    action: "EXECUTED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: AGENT_V2_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        executionMode: row.payload_json.executionMode,
        executedSteps: row.payload_json.executedSteps,
        maxSteps: row.payload_json.maxSteps,
        optimizationScore: row.payload_json.optimizationScore,
        withinSpinUpSla: row.payload_json.withinSpinUpSla,
        version: row.version,
      },
    });
  }

  async execute(ctx: AutonomousAgentV2Context, rawInput: unknown): Promise<{
    data: AutonomousAgentRunRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateAutonomousAgentRunSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid autonomous domain agent v2 payload.",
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

    const existing = await this.repository.findByIdempotencyKey(ctx.tenantId, idempotencyKey);
    if (existing) {
      return { data: existing, event: this.makeEvent(existing, "REPLAYED"), replayed: true };
    }

    const degraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildAutonomousAgentRunPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.executedSteps),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "EXECUTED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<AutonomousAgentRunRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<AutonomousAgentRunRow> {
    const parsed = DeleteAutonomousAgentRunSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid agent run ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Agent run '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: AutonomousAgentV2Context, rawInput: unknown): Promise<{
    data: AutonomousAgentRunRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateAutonomousAgentRunSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid agent run update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Agent run '${parsed.data.id}' not found.`, 404);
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
    const nextExecutionMode: ExecutionMode = nextDegraded
      ? "SINGLE_STEP_SAFE_FALLBACK"
      : "BOUNDED_REACT_DAG";
    const nextExecutedSteps = nextDegraded
      ? Math.min(1, existing.payload_json.topologicalOrder.length)
      : Math.min(existing.payload_json.nodes.length, existing.payload_json.maxSteps);
    const nextRewardSignal =
      parsed.data.rewardSignal !== undefined
        ? parsed.data.rewardSignal
        : existing.payload_json.rewardSignal;
    const nextTrace = buildExecutionTrace({
      tenantId: ctx.tenantId,
      goal: existing.payload_json.goal,
      nodes: existing.payload_json.nodes,
      topologicalOrder: existing.payload_json.topologicalOrder,
      executedSteps: nextExecutedSteps,
      degradedMode: nextDegraded,
    });
    const nextOptimizationScore = computeOptimizationScore({
      totalNodes: existing.payload_json.nodes.length,
      executedSteps: nextExecutedSteps,
      nodes: existing.payload_json.nodes,
      rewardSignal: nextRewardSignal,
      degradedMode: nextDegraded,
    });

    const updatedPayload: AutonomousAgentRunPayload = {
      ...existing.payload_json,
      executedSteps: nextExecutedSteps,
      executionTrace: nextTrace,
      executionMode: nextExecutionMode,
      rewardSignal: nextRewardSignal,
      optimizationScore: nextOptimizationScore,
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
    const parsed = DeleteAutonomousAgentRunSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid agent run ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Agent run '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
