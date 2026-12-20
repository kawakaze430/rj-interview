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
  buildCalibrationConsensusPayload,
  buildImmutableVoteLedger,
  computeConsensusEvaluation,
  createCalibrationConsensusSupabaseRepository,
  enforcePreMeetingScoreLock,
} from "./hiring_committee_calibration_consensus_room_adapter";
import {
  CALIBRATION_CONSENSUS_EVENT_SOURCE,
  CALIBRATION_CONSENSUS_EVENT_TYPE,
  CALIBRATION_CONSENSUS_FEATURE_ID,
  CreateCalibrationConsensusSchema,
  DeleteCalibrationConsensusSchema,
  PACKET_RENDER_SLA_MS,
  UpdateCalibrationConsensusSchema,
  type CalibrationConsensusPayload,
  type CalibrationConsensusRow,
} from "./hiring_committee_calibration_consensus_room_schema";

export interface CalibrationConsensusContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface CalibrationConsensusServiceDeps {
  repository?: CoreStateRepository<CalibrationConsensusPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class CalibrationConsensusRoomService {
  readonly feature_id = CALIBRATION_CONSENSUS_FEATURE_ID;
  readonly event_type = CALIBRATION_CONSENSUS_EVENT_TYPE;

  private readonly repository: CoreStateRepository<CalibrationConsensusPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CalibrationConsensusServiceDeps = {}) {
    this.repository = deps.repository ?? createCalibrationConsensusSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for hiring-committee calibration consensus room.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: CalibrationConsensusRow,
    action: "PROVISIONED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: CALIBRATION_CONSENSUS_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateLoopId: row.payload_json.candidateLoopId,
        roomMode: row.payload_json.roomMode,
        averageScore: row.payload_json.averageScore,
        consensusDecision: row.payload_json.consensusDecision,
        withinPacketRenderSla: row.payload_json.withinPacketRenderSla,
        version: row.version,
      },
    });
  }

  async provision(ctx: CalibrationConsensusContext, rawInput: unknown): Promise<{
    data: CalibrationConsensusRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateCalibrationConsensusSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid calibration consensus room payload.",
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
    const payload = buildCalibrationConsensusPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.roundScorecards.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "PROVISIONED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<CalibrationConsensusRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<CalibrationConsensusRow> {
    const parsed = DeleteCalibrationConsensusSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid calibration consensus room ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Calibration consensus room '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: CalibrationConsensusContext, rawInput: unknown): Promise<{
    data: CalibrationConsensusRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateCalibrationConsensusSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid calibration consensus room update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Calibration consensus room '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    if (
      existing.payload_json.preMeetingScoreLockEnforced === true &&
      parsed.data.preMeetingScoreLockEnforced === false
    ) {
      throw new DomainError(
        "SCORE_LOCK_IMMUTABLE",
        "Pre-meeting score lock cannot be disabled once enforced.",
        409,
      );
    }

    const nextLockEnforced =
      parsed.data.preMeetingScoreLockEnforced ?? existing.payload_json.preMeetingScoreLockEnforced;
    const nextScorecards = parsed.data.roundScorecards ?? existing.payload_json.roundScorecards;
    enforcePreMeetingScoreLock(nextLockEnforced, nextScorecards);

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";

    const startedAt = performance.now();
    const evaluation = computeConsensusEvaluation(nextScorecards);
    const voteLedger = buildImmutableVoteLedger(
      ctx.tenantId,
      existing.payload_json.candidateLoopId,
      nextScorecards,
    );
    const packetRenderLatencyMs = Number(Math.max(0, performance.now() - startedAt).toFixed(2));

    const updatedPayload: CalibrationConsensusPayload = {
      ...existing.payload_json,
      preMeetingScoreLockEnforced: nextLockEnforced,
      roomMode: nextDegraded ? "ASYNC_READ_ONLY_PACKET_FALLBACK" : "LIVE_CALIBRATION_ROOM",
      averageScore: evaluation.averageScore,
      voteTally: evaluation.voteTally,
      consensusDecision: evaluation.consensusDecision,
      voteLedger,
      roundScorecards: nextScorecards,
      packetRenderLatencyMs,
      withinPacketRenderSla: packetRenderLatencyMs < PACKET_RENDER_SLA_MS,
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
    const parsed = DeleteCalibrationConsensusSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid calibration consensus room ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Calibration consensus room '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
