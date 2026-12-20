import crypto from "node:crypto";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  computeAssignmentChecksum,
  evaluateFeatureFlag,
  resolveNormalizedVariants,
} from "./r16_feature_flags_controlled_rollout_sdk_adapter";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  type CreateFeatureFlagEvaluationInput,
  type FeatureFlagAssignmentPayload,
  type FeatureFlagDeleteEventData,
  type FeatureFlagDeleteResponse,
  type FeatureFlagEvaluationResult,
  type FeatureFlagListResponse,
  type FeatureFlagOperationResponse,
  type FeatureFlagSingleResponse,
  type GetFeatureFlagQueryInput,
  type UpdateFeatureFlagAssignmentInput,
} from "./r16_feature_flags_controlled_rollout_sdk_schema";

export interface FeatureFlagActorContext {
  tenantId: string;
  actorId: string;
}

export interface FeatureFlagServiceDependencies {
  repository: CoreStateRepository<FeatureFlagAssignmentPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function buildEvaluationFromPayload(
  payload: FeatureFlagAssignmentPayload,
): FeatureFlagEvaluationResult {
  return {
    flagKey: payload.flagKey,
    subjectKey: payload.subjectKey,
    assignedVariant: payload.assignedVariant,
    controlVariant: payload.controlVariant,
    enabled: payload.enabled,
    killSwitch: payload.killSwitch,
    degraded: payload.degraded,
    rolloutPercentage: payload.rolloutPercentage,
    rolloutBasisPoints: payload.rolloutBasisPoints,
    bucketBasisPoints: payload.bucketBasisPoints,
    bucketDigestHex: payload.bucketDigestHex,
    assignmentReason: payload.assignmentReason,
    evaluationMs: payload.evaluationMs,
    withinEvalSla: payload.withinEvalSla,
  };
}

export class FeatureFlagControlledRolloutService {
  private readonly repository: CoreStateRepository<FeatureFlagAssignmentPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: FeatureFlagServiceDependencies) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): number {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant feature flag evaluation rate limit exceeded.",
        429,
        {
          retryAfterSeconds: decision.retryAfterSeconds,
          remaining: decision.remaining,
        },
      );
    }
    return decision.remaining;
  }

  async evaluateAndAssign(
    ctx: FeatureFlagActorContext,
    input: CreateFeatureFlagEvaluationInput,
    idempotencyKeyHeader?: string | null,
  ): Promise<FeatureFlagOperationResponse> {
    const rateLimitRemaining = this.enforceRateLimit(ctx.tenantId);

    const resolvedIdempotencyKey =
      idempotencyKeyHeader?.trim() ||
      input.idempotencyKey?.trim() ||
      computeSha256Hex({
        featureId: FEATURE_ID,
        tenantId: ctx.tenantId,
        flagKey: input.flagKey,
        subjectKey: input.subjectKey,
        environment: input.environment,
      });

    const breakerOpen = this.circuitBreaker.isOpen(ctx.tenantId);

    if (!breakerOpen) {
      try {
        const existing = await this.repository.findByIdempotencyKey(
          ctx.tenantId,
          resolvedIdempotencyKey,
        );
        if (existing) {
          this.circuitBreaker.recordSuccess(ctx.tenantId);
          const evaluation = buildEvaluationFromPayload(existing.payload_json);
          const cloudEvent = buildCloudEvent({
            source: EVENT_SOURCE,
            type: EVENT_TYPE,
            subject: `${existing.payload_json.flagKey}:${existing.payload_json.subjectKey}`,
            tenantId: ctx.tenantId,
            auditChecksum: existing.audit_checksum,
            data: existing.payload_json,
          });
          return {
            record: existing,
            evaluation,
            replayed: true,
            degraded: existing.status === "DEGRADED" || existing.payload_json.degraded,
            cloudEvent,
            usageUnitsConsumed: 0,
            rateLimitRemaining,
          };
        }
      } catch {
        this.circuitBreaker.recordFailure(ctx.tenantId);
      }
    }

    const degradedMode =
      input.simulateDegraded || this.circuitBreaker.isOpen(ctx.tenantId);

    const normalizedVariants = resolveNormalizedVariants(
      input.variants,
      input.controlVariant,
    );

    const evaluation = evaluateFeatureFlag({
      tenantId: ctx.tenantId,
      flagKey: input.flagKey,
      subjectKey: input.subjectKey,
      rolloutPercentage: input.rolloutPercentage,
      controlVariant: input.controlVariant,
      variants: normalizedVariants,
      killSwitch: input.killSwitch,
      degradedMode,
    });

    const evaluatedAt = new Date().toISOString();
    const payload: FeatureFlagAssignmentPayload = {
      featureId: FEATURE_ID,
      flagKey: evaluation.flagKey,
      subjectKey: evaluation.subjectKey,
      environment: input.environment,
      rolloutPercentage: evaluation.rolloutPercentage,
      rolloutBasisPoints: evaluation.rolloutBasisPoints,
      bucketBasisPoints: evaluation.bucketBasisPoints,
      bucketDigestHex: evaluation.bucketDigestHex,
      controlVariant: evaluation.controlVariant,
      variants: normalizedVariants,
      assignedVariant: evaluation.assignedVariant,
      enabled: evaluation.enabled,
      killSwitch: evaluation.killSwitch,
      degraded: evaluation.degraded,
      assignmentReason: evaluation.assignmentReason,
      evaluationMs: evaluation.evaluationMs,
      withinEvalSla: evaluation.withinEvalSla,
      attributes: input.attributes,
      evaluatedAt,
    };

    const auditChecksum = computeAssignmentChecksum(payload);
    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";
    const recordId = crypto.randomUUID();

    if (this.circuitBreaker.isOpen(ctx.tenantId)) {
      return this.buildEphemeralDegradedFallback(
        ctx,
        recordId,
        resolvedIdempotencyKey,
        payload,
        evaluation,
        auditChecksum,
        rateLimitRemaining,
      );
    }

    try {
      const inserted = await this.repository.insert({
        id: recordId,
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        idempotency_key: resolvedIdempotencyKey,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });

      await this.repository.recordUsage({
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        feature_id: FEATURE_ID,
        resource_id: inserted.id,
        units_consumed: 1,
        event_type: EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      if (!degradedMode) {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }

      const cloudEvent = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: `${payload.flagKey}:${payload.subjectKey}`,
        tenantId: ctx.tenantId,
        auditChecksum,
        data: payload,
      });

      return {
        record: inserted,
        evaluation,
        replayed: false,
        degraded: degradedMode,
        cloudEvent,
        usageUnitsConsumed: 1,
        rateLimitRemaining,
      };
    } catch {
      this.circuitBreaker.recordFailure(ctx.tenantId);

      const fallbackEvaluation = evaluateFeatureFlag({
        tenantId: ctx.tenantId,
        flagKey: input.flagKey,
        subjectKey: input.subjectKey,
        rolloutPercentage: input.rolloutPercentage,
        controlVariant: input.controlVariant,
        variants: normalizedVariants,
        killSwitch: input.killSwitch,
        degradedMode: true,
      });

      const fallbackPayload: FeatureFlagAssignmentPayload = {
        ...payload,
        assignedVariant: fallbackEvaluation.assignedVariant,
        enabled: fallbackEvaluation.enabled,
        degraded: true,
        assignmentReason: fallbackEvaluation.assignmentReason,
        evaluationMs: fallbackEvaluation.evaluationMs,
        withinEvalSla: fallbackEvaluation.withinEvalSla,
      };
      const fallbackChecksum = computeAssignmentChecksum(fallbackPayload);

      return this.buildEphemeralDegradedFallback(
        ctx,
        recordId,
        resolvedIdempotencyKey,
        fallbackPayload,
        fallbackEvaluation,
        fallbackChecksum,
        rateLimitRemaining,
      );
    }
  }

  private buildEphemeralDegradedFallback(
    ctx: FeatureFlagActorContext,
    recordId: string,
    idempotencyKey: string,
    payload: FeatureFlagAssignmentPayload,
    evaluation: FeatureFlagEvaluationResult,
    auditChecksum: string,
    rateLimitRemaining: number,
  ): FeatureFlagOperationResponse {
    const now = payload.evaluatedAt;
    const fallbackRow: CoreStateRow<FeatureFlagAssignmentPayload> = {
      id: recordId,
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      idempotency_key: idempotencyKey,
      status: "DEGRADED",
      version: 1,
      payload_json: payload,
      audit_checksum: auditChecksum,
      created_at: now,
      updated_at: now,
    };

    const cloudEvent = buildCloudEvent({
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      subject: `${payload.flagKey}:${payload.subjectKey}`,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: payload,
    });

    return {
      record: fallbackRow,
      evaluation,
      replayed: false,
      degraded: true,
      cloudEvent,
      usageUnitsConsumed: 0,
      rateLimitRemaining,
    };
  }

  async getAssignments(
    ctx: FeatureFlagActorContext,
    query: GetFeatureFlagQueryInput,
  ): Promise<FeatureFlagSingleResponse | FeatureFlagListResponse> {
    const rateLimitRemaining = this.enforceRateLimit(ctx.tenantId);

    if (query.id) {
      const item = await this.repository.findById(ctx.tenantId, query.id);
      if (!item) {
        throw new DomainError(
          "NOT_FOUND",
          `Feature flag assignment '${query.id}' not found.`,
          404,
        );
      }
      const totalConsumedUnits = await this.repository.getTotalConsumedUnits(
        ctx.tenantId,
        FEATURE_ID,
      );
      return {
        item,
        totalConsumedUnits,
        rateLimitRemaining,
      };
    }

    const rows = await this.repository.listByTenant(ctx.tenantId, query.limit);
    const items = query.flagKey
      ? rows.filter((row) => row.payload_json.flagKey === query.flagKey)
      : rows;
    const totalConsumedUnits = await this.repository.getTotalConsumedUnits(
      ctx.tenantId,
      FEATURE_ID,
    );

    return {
      items,
      count: items.length,
      totalConsumedUnits,
      rateLimitRemaining,
    };
  }

  async updateAssignment(
    ctx: FeatureFlagActorContext,
    input: UpdateFeatureFlagAssignmentInput,
  ): Promise<FeatureFlagOperationResponse> {
    const rateLimitRemaining = this.enforceRateLimit(ctx.tenantId);

    const existing = await this.repository.findById(ctx.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Feature flag assignment '${input.id}' not found.`,
        404,
      );
    }

    const prev = existing.payload_json;
    const nextControlVariant = input.controlVariant ?? prev.controlVariant;
    const nextRolloutPercentage =
      input.rolloutPercentage ?? prev.rolloutPercentage;
    const nextKillSwitch = input.killSwitch ?? prev.killSwitch;
    const nextEnvironment = input.environment ?? prev.environment;
    const nextAttributes = input.attributes ?? prev.attributes;
    const nextVariants = resolveNormalizedVariants(
      input.variants ?? prev.variants,
      nextControlVariant,
    );
    const degradedMode =
      (input.simulateDegraded ?? false) ||
      this.circuitBreaker.isOpen(ctx.tenantId);

    const evaluation = evaluateFeatureFlag({
      tenantId: ctx.tenantId,
      flagKey: prev.flagKey,
      subjectKey: prev.subjectKey,
      rolloutPercentage: nextRolloutPercentage,
      controlVariant: nextControlVariant,
      variants: nextVariants,
      killSwitch: nextKillSwitch,
      degradedMode,
    });

    const nextPayload: FeatureFlagAssignmentPayload = {
      featureId: FEATURE_ID,
      flagKey: prev.flagKey,
      subjectKey: prev.subjectKey,
      environment: nextEnvironment,
      rolloutPercentage: evaluation.rolloutPercentage,
      rolloutBasisPoints: evaluation.rolloutBasisPoints,
      bucketBasisPoints: evaluation.bucketBasisPoints,
      bucketDigestHex: evaluation.bucketDigestHex,
      controlVariant: evaluation.controlVariant,
      variants: nextVariants,
      assignedVariant: evaluation.assignedVariant,
      enabled: evaluation.enabled,
      killSwitch: evaluation.killSwitch,
      degraded: evaluation.degraded,
      assignmentReason: evaluation.assignmentReason,
      evaluationMs: evaluation.evaluationMs,
      withinEvalSla: evaluation.withinEvalSla,
      attributes: nextAttributes,
      evaluatedAt: new Date().toISOString(),
    };

    const auditChecksum = computeAssignmentChecksum(nextPayload);
    const status: CoreExecutionStatus = degradedMode ? "DEGRADED" : "COMPLETED";

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status,
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "OPTIMISTIC_LOCK_CONFLICT",
        `Optimistic lock conflict for assignment '${input.id}': expected version ${input.expectedVersion}.`,
        409,
        {
          id: input.id,
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: FEATURE_ID,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    if (!degradedMode) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const cloudEvent = buildCloudEvent({
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      subject: `${nextPayload.flagKey}:${nextPayload.subjectKey}`,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: nextPayload,
    });

    return {
      record: updated,
      evaluation,
      replayed: false,
      degraded: degradedMode,
      cloudEvent,
      usageUnitsConsumed: 1,
      rateLimitRemaining,
    };
  }

  async deleteAssignment(
    ctx: FeatureFlagActorContext,
    id: string,
  ): Promise<FeatureFlagDeleteResponse> {
    const rateLimitRemaining = this.enforceRateLimit(ctx.tenantId);

    const deleted = await this.repository.deleteById(ctx.tenantId, id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Feature flag assignment '${id}' not found.`,
        404,
      );
    }

    const deletedAt = new Date().toISOString();
    const eventData: FeatureFlagDeleteEventData = {
      featureId: FEATURE_ID,
      deletedId: id,
      actorId: ctx.actorId,
      deletedAt,
    };
    const auditChecksum = computeSha256Hex(eventData);

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: FEATURE_ID,
      resource_id: id,
      units_consumed: 1,
      event_type: EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const cloudEvent = buildCloudEvent({
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      subject: `delete:${id}`,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: eventData,
    });

    return {
      deleted: true,
      id,
      cloudEvent,
      rateLimitRemaining,
    };
  }
}
