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
  buildOpenWeightStrategyPayload,
  computeStrategyDigestSha256,
  createOpenWeightStrategySupabaseRepository,
} from "./open_weight_ai_model_research_gpu_strategy_adapter";
import {
  CreateOpenWeightStrategySchema,
  DeleteOpenWeightStrategySchema,
  OPEN_WEIGHT_STRATEGY_EVENT_SOURCE,
  OPEN_WEIGHT_STRATEGY_EVENT_TYPE,
  OPEN_WEIGHT_STRATEGY_FEATURE_ID,
  UpdateOpenWeightStrategySchema,
  type OpenWeightStrategyPayload,
  type OpenWeightStrategyRow,
} from "./open_weight_ai_model_research_gpu_strategy_schema";

export interface OpenWeightStrategyContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface OpenWeightStrategyListOptions {
  status?: CoreExecutionStatus;
  search?: string;
}

export interface OpenWeightStrategyServiceDeps {
  repository?: CoreStateRepository<OpenWeightStrategyPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class OpenWeightStrategyService {
  readonly feature_id = OPEN_WEIGHT_STRATEGY_FEATURE_ID;
  readonly event_type = OPEN_WEIGHT_STRATEGY_EVENT_TYPE;

  private readonly repository: CoreStateRepository<OpenWeightStrategyPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: OpenWeightStrategyServiceDeps = {}) {
    this.repository = deps.repository ?? createOpenWeightStrategySupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for open-weight AI model strategy.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: OpenWeightStrategyRow,
    action: "CREATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: OPEN_WEIGHT_STRATEGY_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        strategyName: row.payload_json.strategyName,
        deploymentTier: row.payload_json.deploymentTier,
        fineTuningMethod: row.payload_json.fineTuningMethod,
        strategyMode: row.payload_json.strategyMode,
        licenseCompliancePassed: row.payload_json.licenseCompliancePassed,
        blockedRestrictedModels: row.payload_json.blockedRestrictedModels,
        totalApprovedVramGb: row.payload_json.totalApprovedVramGb,
        fitsVramBudget: row.payload_json.fitsVramBudget,
        estimatedMonthlyComputeUsd: row.payload_json.estimatedMonthlyComputeUsd,
        strategyDigestSha256: row.payload_json.strategyDigestSha256,
        version: row.version,
      },
    });
  }

  async create(ctx: OpenWeightStrategyContext, rawInput: unknown): Promise<{
    data: OpenWeightStrategyRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateOpenWeightStrategySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid open-weight AI model strategy request payload.",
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
            strategyName: parsed.data.strategyName,
            deploymentTier: parsed.data.deploymentTier,
            availableVramGb: parsed.data.availableVramGb,
            monthlyTokensMillions: parsed.data.monthlyTokensMillions,
            fineTuningMethod: parsed.data.fineTuningMethod,
            candidateModelIds: parsed.data.candidateModels.map((model) => model.modelId),
          });

    const existing = await this.repository.findByIdempotencyKey(ctx.tenantId, idempotencyKey);
    if (existing) {
      return { data: existing, event: this.makeEvent(existing, "REPLAYED"), replayed: true };
    }

    const baseDegraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!baseDegraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const payload = buildOpenWeightStrategyPayload(parsed.data, ctx.tenantId, baseDegraded);
    const status: CoreExecutionStatus = payload.degradedMode ? "DEGRADED" : "COMPLETED";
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

    return { data: row, event: this.makeEvent(row, "CREATED"), replayed: false };
  }

  async list(
    tenantId: string,
    limit = 50,
    options?: OpenWeightStrategyListOptions,
  ): Promise<OpenWeightStrategyRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100), options);
  }

  async getById(tenantId: string, id: string): Promise<OpenWeightStrategyRow> {
    const parsed = DeleteOpenWeightStrategySchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid open-weight AI model strategy record ID.",
        400,
      );
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Open-weight AI model strategy record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: OpenWeightStrategyContext, rawInput: unknown): Promise<{
    data: OpenWeightStrategyRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateOpenWeightStrategySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid open-weight AI model strategy update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Open-weight AI model strategy record '${parsed.data.id}' not found.`,
        404,
      );
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const guardFailed =
      !existing.payload_json.licenseCompliancePassed || !existing.payload_json.fitsVramBudget;
    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded || guardFailed
        : existing.payload_json.degradedMode || guardFailed;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";

    const strategyDigestSha256 = computeStrategyDigestSha256({
      featureId: this.feature_id,
      tenantId: ctx.tenantId,
      strategyName: existing.payload_json.strategyName,
      deploymentTier: existing.payload_json.deploymentTier,
      availableVramGb: existing.payload_json.availableVramGb,
      monthlyTokensMillions: existing.payload_json.monthlyTokensMillions,
      fineTuningMethod: existing.payload_json.fineTuningMethod,
      approvedModelIds: existing.payload_json.approvedModels.map((model) => model.modelId),
      blockedRestrictedModels: existing.payload_json.blockedRestrictedModels,
      licenseCompliancePassed: existing.payload_json.licenseCompliancePassed,
      totalApprovedVramGb: existing.payload_json.totalApprovedVramGb,
      fitsVramBudget: existing.payload_json.fitsVramBudget,
      estimatedMonthlyComputeUsd: existing.payload_json.estimatedMonthlyComputeUsd,
      delegatedModalities: existing.payload_json.delegatedModalities,
      degradedMode: nextDegraded,
    });

    const updatedPayload: OpenWeightStrategyPayload = {
      ...existing.payload_json,
      strategyMode: nextDegraded
        ? "OWN_GUARD_RESTRICTED_FALLBACK"
        : "OWN_GUARD_OSI_VERIFIED",
      strategyDigestSha256,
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
    const parsed = DeleteOpenWeightStrategySchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid open-weight AI model strategy record ID.",
        400,
      );
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Open-weight AI model strategy record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
