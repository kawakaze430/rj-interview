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
  assertAllVariantsVerified,
  buildLeakRadarPolymorphicPayload,
  computePolymorphicManifestDigest,
  createLeakRadarPolymorphicSupabaseRepository,
  evaluatePolymorphicVariants,
} from "./question_bank_leak_radar_polymorphic_generator_adapter";
import {
  CreateLeakRadarPolymorphicSchema,
  DeleteLeakRadarPolymorphicSchema,
  LEAK_RADAR_EVENT_SOURCE,
  LEAK_RADAR_EVENT_TYPE,
  LEAK_RADAR_FEATURE_ID,
  UpdateLeakRadarPolymorphicSchema,
  type LeakRadarPolymorphicPayload,
  type LeakRadarPolymorphicRow,
} from "./question_bank_leak_radar_polymorphic_generator_schema";

export interface LeakRadarPolymorphicContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface LeakRadarPolymorphicServiceDeps {
  repository?: CoreStateRepository<LeakRadarPolymorphicPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class LeakRadarPolymorphicService {
  readonly feature_id = LEAK_RADAR_FEATURE_ID;
  readonly event_type = LEAK_RADAR_EVENT_TYPE;

  private readonly repository: CoreStateRepository<LeakRadarPolymorphicPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: LeakRadarPolymorphicServiceDeps = {}) {
    this.repository = deps.repository ?? createLeakRadarPolymorphicSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for leak radar polymorphic generator.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: LeakRadarPolymorphicRow,
    action: "GENERATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: LEAK_RADAR_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        sourceQuestionId: row.payload_json.sourceQuestionId,
        leakExposureLevel: row.payload_json.leakExposureLevel,
        quarantineRecommended: row.payload_json.quarantineRecommended,
        generatorMode: row.payload_json.generatorMode,
        verifiedVariantsCount: row.payload_json.verifiedVariantsCount,
        irtDriftWithinTolerance: row.payload_json.irtDriftWithinTolerance,
        version: row.version,
      },
    });
  }

  async generate(
    ctx: LeakRadarPolymorphicContext,
    rawInput: unknown,
  ): Promise<{
    data: LeakRadarPolymorphicRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateLeakRadarPolymorphicSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid leak radar polymorphic generator payload.",
        400,
        {
          issues: parsed.error.issues,
        },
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
    const status: CoreExecutionStatus = degraded ? "DEGRADED" : "COMPLETED";
    const payload = buildLeakRadarPolymorphicPayload(parsed.data, ctx.tenantId, degraded);

    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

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
      units_consumed: Math.max(1, payload.variantsTotal),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "GENERATED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<LeakRadarPolymorphicRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<LeakRadarPolymorphicRow> {
    const parsed = DeleteLeakRadarPolymorphicSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid leak radar record ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Leak radar record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(
    ctx: LeakRadarPolymorphicContext,
    rawInput: unknown,
  ): Promise<{
    data: LeakRadarPolymorphicRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateLeakRadarPolymorphicSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid leak radar polymorphic update payload.",
        400,
        {
          issues: parsed.error.issues,
        },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Leak radar record '${parsed.data.id}' not found.`,
        404,
      );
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
    const nextLeakSimilarityScore =
      parsed.data.leakSimilarityScore ?? existing.payload_json.leakSimilarityScore;
    const nextDetectedLeakSources =
      parsed.data.detectedLeakSources ?? existing.payload_json.detectedLeakSources;
    const nextTargetDomain = parsed.data.targetDomain ?? existing.payload_json.targetDomain;
    const nextVariants = parsed.data.variants ?? existing.payload_json.variants;

    assertAllVariantsVerified(nextVariants);

    const evaluated = evaluatePolymorphicVariants(
      existing.payload_json.sourceIrtDifficulty,
      nextLeakSimilarityScore,
      nextVariants,
    );

    const polymorphicManifestDigestSha256 = computePolymorphicManifestDigest({
      tenantId: ctx.tenantId,
      sourceQuestionId: existing.payload_json.sourceQuestionId,
      sourcePromptHash: existing.payload_json.sourcePromptHash,
      sourceIrtDifficulty: existing.payload_json.sourceIrtDifficulty,
      targetDomain: nextTargetDomain,
      variants: nextVariants,
    });

    const updatedPayload: LeakRadarPolymorphicPayload = {
      ...existing.payload_json,
      leakSimilarityScore: nextLeakSimilarityScore,
      leakExposureLevel: evaluated.leakExposureLevel,
      quarantineRecommended: evaluated.quarantineRecommended,
      detectedLeakSources: nextDetectedLeakSources,
      targetDomain: nextTargetDomain,
      generatorMode: nextDegraded
        ? "QUARANTINE_STATIC_POOL_FALLBACK"
        : "POLYMORPHIC_LLM_VERIFIED",
      variants: nextVariants,
      variantsTotal: evaluated.variantsTotal,
      verifiedVariantsCount: evaluated.verifiedVariantsCount,
      allVariantsVerified: evaluated.allVariantsVerified,
      maxIrtDrift: evaluated.maxIrtDrift,
      irtDriftWithinTolerance: evaluated.irtDriftWithinTolerance,
      polymorphicManifestDigestSha256,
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
    const parsed = DeleteLeakRadarPolymorphicSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid leak radar record ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Leak radar record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
