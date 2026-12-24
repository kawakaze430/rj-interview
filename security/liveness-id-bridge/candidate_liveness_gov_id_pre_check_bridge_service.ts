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
  buildLivenessIdBridgePayload,
  computeEphemeralMatchHash,
  createLivenessIdBridgeSupabaseRepository,
  evaluateVerificationVerdict,
} from "./candidate_liveness_gov_id_pre_check_bridge_adapter";
import {
  CreateLivenessIdCheckSchema,
  DeleteLivenessIdCheckSchema,
  LIVENESS_ID_BRIDGE_EVENT_SOURCE,
  LIVENESS_ID_BRIDGE_EVENT_TYPE,
  LIVENESS_ID_BRIDGE_FEATURE_ID,
  UpdateLivenessIdCheckSchema,
  VERIFICATION_SLA_MS,
  type LivenessIdBridgePayload,
  type LivenessIdBridgeRow,
} from "./candidate_liveness_gov_id_pre_check_bridge_schema";

export interface LivenessIdBridgeContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface LivenessIdBridgeServiceDeps {
  repository?: CoreStateRepository<LivenessIdBridgePayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class CandidateLivenessGovIdPreCheckBridgeService {
  readonly feature_id = LIVENESS_ID_BRIDGE_FEATURE_ID;
  readonly event_type = LIVENESS_ID_BRIDGE_EVENT_TYPE;

  private readonly repository: CoreStateRepository<LivenessIdBridgePayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: LivenessIdBridgeServiceDeps = {}) {
    this.repository = deps.repository ?? createLivenessIdBridgeSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for liveness and gov-ID pre-check bridge.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: LivenessIdBridgeRow,
    action: "VERIFIED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: LIVENESS_ID_BRIDGE_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateSessionId: row.payload_json.candidateSessionId,
        documentType: row.payload_json.documentType,
        bridgeMode: row.payload_json.bridgeMode,
        verificationVerdict: row.payload_json.verificationVerdict,
        rawArtifactsPurged: row.payload_json.rawArtifactsPurged,
        rawArtifactsRetainedCount: row.payload_json.rawArtifactsRetainedCount,
        withinVerificationSla: row.payload_json.withinVerificationSla,
        version: row.version,
      },
    });
  }

  async verify(ctx: LivenessIdBridgeContext, rawInput: unknown): Promise<{
    data: LivenessIdBridgeRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    const startedAt = Date.now();
    this.enforceRateLimit(ctx.tenantId);

    const parsed = CreateLivenessIdCheckSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid liveness and gov-ID pre-check payload.",
        400,
        { issues: parsed.error.issues },
      );
    }
    if (!parsed.data.consentGranted) {
      throw new DomainError(
        "CONSENT_REQUIRED",
        "Explicit candidate consent is required before running liveness and gov-ID verification.",
        400,
      );
    }

    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            candidateSessionId: parsed.data.candidateSessionId,
            documentType: parsed.data.documentType,
            livenessScore: parsed.data.livenessScore,
            faceMatchScore: parsed.data.faceMatchScore,
            ocrIntegrityPassed: parsed.data.ocrIntegrityPassed,
            simulateDegraded: Boolean(parsed.data.simulateDegraded),
            ephemeralMatchHashSha256: computeEphemeralMatchHash({
              tenantId: ctx.tenantId,
              candidateSessionId: parsed.data.candidateSessionId,
              documentType: parsed.data.documentType,
              livenessScore: parsed.data.livenessScore,
              faceMatchScore: parsed.data.faceMatchScore,
              ocrIntegrityPassed: parsed.data.ocrIntegrityPassed,
              ephemeralSelfieToken: parsed.data.ephemeralSelfieToken,
              ephemeralIdDocumentToken: parsed.data.ephemeralIdDocumentToken,
            }),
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
    const verificationLatencyMs = Date.now() - startedAt;
    const payload = buildLivenessIdBridgePayload(
      parsed.data,
      ctx.tenantId,
      degraded,
      verificationLatencyMs,
    );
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

    return { data: row, event: this.makeEvent(row, "VERIFIED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<LivenessIdBridgeRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<LivenessIdBridgeRow> {
    const parsed = DeleteLivenessIdCheckSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid liveness check ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Liveness check '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: LivenessIdBridgeContext, rawInput: unknown): Promise<{
    data: LivenessIdBridgeRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    const startedAt = Date.now();
    this.enforceRateLimit(ctx.tenantId);

    const parsed = UpdateLivenessIdCheckSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid liveness and gov-ID pre-check update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Liveness check '${parsed.data.id}' not found.`, 404);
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
    const nextLivenessScore = parsed.data.livenessScore ?? existing.payload_json.livenessScore;
    const nextFaceMatchScore = parsed.data.faceMatchScore ?? existing.payload_json.faceMatchScore;
    const nextOcrIntegrityPassed =
      parsed.data.ocrIntegrityPassed ?? existing.payload_json.ocrIntegrityPassed;
    const nextVerdict = evaluateVerificationVerdict(
      nextLivenessScore,
      nextFaceMatchScore,
      nextOcrIntegrityPassed,
    );
    const verificationLatencyMs = Math.max(0, Math.round(Date.now() - startedAt));

    const updatedPayload: LivenessIdBridgePayload = {
      ...existing.payload_json,
      bridgeMode: nextDegraded
        ? "MANUAL_HUMAN_PROCTOR_FALLBACK"
        : "AUTOMATED_LIVENESS_ID_BRIDGE",
      livenessScore: nextLivenessScore,
      faceMatchScore: nextFaceMatchScore,
      ocrIntegrityPassed: nextOcrIntegrityPassed,
      verificationVerdict: nextVerdict,
      rawArtifactsPurged: true,
      rawArtifactsRetainedCount: 0,
      verificationLatencyMs,
      withinVerificationSla: verificationLatencyMs < VERIFICATION_SLA_MS,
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
    const parsed = DeleteLivenessIdCheckSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid liveness check ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Liveness check '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
