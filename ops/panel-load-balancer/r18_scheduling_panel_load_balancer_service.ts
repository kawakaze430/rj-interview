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
  buildPanelLoadBalancerPayload,
  createPanelLoadBalancerSupabaseRepository,
  evaluatePanelSelection,
} from "./r18_scheduling_panel_load_balancer_adapter";
import {
  CreatePanelLoadBalancerSchema,
  DeletePanelLoadBalancerSchema,
  PANEL_LOAD_BALANCER_EVENT_SOURCE,
  PANEL_LOAD_BALANCER_EVENT_TYPE,
  PANEL_LOAD_BALANCER_FEATURE_ID,
  UpdatePanelLoadBalancerSchema,
  type PanelLoadBalancerPayload,
  type PanelLoadBalancerRow,
} from "./r18_scheduling_panel_load_balancer_schema";

export interface PanelLoadBalancerContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface PanelLoadBalancerServiceDeps {
  repository?: CoreStateRepository<PanelLoadBalancerPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class PanelLoadBalancerService {
  readonly feature_id = PANEL_LOAD_BALANCER_FEATURE_ID;
  readonly event_type = PANEL_LOAD_BALANCER_EVENT_TYPE;

  private readonly repository: CoreStateRepository<PanelLoadBalancerPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: PanelLoadBalancerServiceDeps = {}) {
    this.repository = deps.repository ?? createPanelLoadBalancerSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for scheduling panel load-balancer.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: PanelLoadBalancerRow,
    action: "SCHEDULED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: PANEL_LOAD_BALANCER_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        requisitionId: row.payload_json.requisitionId,
        balancerMode: row.payload_json.balancerMode,
        selectedCount: row.payload_json.selectedPanel.length,
        doubleBookingsCount: row.payload_json.doubleBookingsCount,
        bookingLatencyMs: row.payload_json.bookingLatencyMs,
        version: row.version,
      },
    });
  }

  async schedule(ctx: PanelLoadBalancerContext, rawInput: unknown): Promise<{
    data: PanelLoadBalancerRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreatePanelLoadBalancerSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid panel load-balancer payload.", 400, {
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

    const degraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildPanelLoadBalancerPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.selectedPanel.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "SCHEDULED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<PanelLoadBalancerRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<PanelLoadBalancerRow> {
    const parsed = DeletePanelLoadBalancerSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid panel schedule ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Panel schedule '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: PanelLoadBalancerContext, rawInput: unknown): Promise<{
    data: PanelLoadBalancerRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdatePanelLoadBalancerSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid panel schedule update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Panel schedule '${parsed.data.id}' not found.`, 404);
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
    const nextSlotStartIso = parsed.data.slotStartIso ?? existing.payload_json.slotStartIso;
    const nextSlotEndIso = parsed.data.slotEndIso ?? existing.payload_json.slotEndIso;
    const nextRequiredSkills = parsed.data.requiredSkills
      ? Array.from(new Set(parsed.data.requiredSkills.map((s) => s.trim()))).sort()
      : existing.payload_json.requiredSkills;
    const nextRoundsNeeded = parsed.data.roundsNeeded ?? existing.payload_json.roundsNeeded;
    const nextCandidateTimezone =
      parsed.data.candidateTimezone ?? existing.payload_json.candidateTimezone;
    const nextInterviewerPool =
      parsed.data.interviewerPool ?? existing.payload_json.interviewerPool;

    const evalResult = evaluatePanelSelection({
      slotStartIso: nextSlotStartIso,
      requiredSkills: nextRequiredSkills,
      roundsNeeded: nextRoundsNeeded,
      candidateTimezone: nextCandidateTimezone,
      interviewerPool: nextInterviewerPool,
      degradedMode: nextDegraded,
    });

    const scheduleDigestSha256 = computeSha256Hex({
      tenantId: ctx.tenantId,
      requisitionId: existing.payload_json.requisitionId,
      slotStartIso: nextSlotStartIso,
      slotEndIso: nextSlotEndIso,
      selectedInterviewerIds: evalResult.selectedPanel.map((p) => p.interviewerId),
      degradedMode: nextDegraded,
    });

    const updatedPayload: PanelLoadBalancerPayload = {
      ...existing.payload_json,
      slotStartIso: nextSlotStartIso,
      slotEndIso: nextSlotEndIso,
      requiredSkills: nextRequiredSkills,
      roundsNeeded: nextRoundsNeeded,
      candidateTimezone: nextCandidateTimezone,
      interviewerPool: nextInterviewerPool,
      balancerMode: nextDegraded
        ? "MANUAL_COORDINATOR_QUEUE_FALLBACK"
        : "WEIGHTED_AUTO_ASSIGN",
      selectedPanel: evalResult.selectedPanel,
      filteredConflictCount: evalResult.filteredConflictCount,
      filteredCapCount: evalResult.filteredCapCount,
      doubleBookingsCount: evalResult.doubleBookingsCount,
      unfilledRoundsCount: evalResult.unfilledRoundsCount,
      bookingLatencyMs: evalResult.bookingLatencyMs,
      withinBookingSla: evalResult.withinBookingSla,
      scheduleDigestSha256,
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
    const parsed = DeletePanelLoadBalancerSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid panel schedule ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Panel schedule '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
