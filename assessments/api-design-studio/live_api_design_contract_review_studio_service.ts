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
  buildApiDesignStudioPayload,
  createApiDesignStudioSupabaseRepository,
  evaluateApiContract,
} from "./live_api_design_contract_review_studio_adapter";
import {
  API_DESIGN_STUDIO_EVENT_SOURCE,
  API_DESIGN_STUDIO_EVENT_TYPE,
  API_DESIGN_STUDIO_FEATURE_ID,
  CreateApiDesignStudioSchema,
  DeleteApiDesignStudioSchema,
  UpdateApiDesignStudioSchema,
  type ApiDesignStudioPayload,
  type ApiDesignStudioRow,
} from "./live_api_design_contract_review_studio_schema";

export interface ApiDesignStudioContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface ApiDesignStudioListOptions {
  status?: CoreExecutionStatus;
  search?: string;
}

export interface ApiDesignStudioServiceDeps {
  repository?: CoreStateRepository<ApiDesignStudioPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class LiveApiDesignStudioService {
  readonly feature_id = API_DESIGN_STUDIO_FEATURE_ID;
  readonly event_type = API_DESIGN_STUDIO_EVENT_TYPE;

  private readonly repository: CoreStateRepository<ApiDesignStudioPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: ApiDesignStudioServiceDeps = {}) {
    this.repository = deps.repository ?? createApiDesignStudioSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for API design & contract-review studio.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: ApiDesignStudioRow,
    action: "EVALUATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: API_DESIGN_STUDIO_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateSessionId: row.payload_json.candidateSessionId,
        specFormat: row.payload_json.specFormat,
        criteriaPassedCount: row.payload_json.criteriaPassedCount,
        architecturalScorePct: row.payload_json.architecturalScorePct,
        linterMode: row.payload_json.linterMode,
        version: row.version,
      },
    });
  }

  async evaluate(
    ctx: ApiDesignStudioContext,
    rawInput: unknown,
  ): Promise<{
    data: ApiDesignStudioRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateApiDesignStudioSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid API design studio payload.",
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
    const payload = buildApiDesignStudioPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, parsed.data.mockClientTests.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "EVALUATED"), replayed: false };
  }

  async list(
    tenantId: string,
    limit = 50,
    options?: ApiDesignStudioListOptions,
  ): Promise<ApiDesignStudioRow[]> {
    const normalizedLimit = Math.min(Math.max(1, limit), 100);
    const normalizedOptions =
      options && (options.status !== undefined || (options.search !== undefined && options.search.length > 0))
        ? {
            ...(options.status !== undefined ? { status: options.status } : {}),
            ...(options.search !== undefined && options.search.length > 0
              ? { search: options.search }
              : {}),
          }
        : undefined;
    return this.repository.listByTenant(tenantId, normalizedLimit, normalizedOptions);
  }

  async getById(tenantId: string, id: string): Promise<ApiDesignStudioRow> {
    const parsed = DeleteApiDesignStudioSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid API design studio ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `API design studio record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(
    ctx: ApiDesignStudioContext,
    rawInput: unknown,
  ): Promise<{
    data: ApiDesignStudioRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateApiDesignStudioSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid API design studio update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `API design studio record '${parsed.data.id}' not found.`,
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

    const schemaChanged = parsed.data.schemaContent !== undefined;
    const testsChanged = parsed.data.mockClientTests !== undefined;
    const nextSchemaContent =
      parsed.data.schemaContent ?? existing.payload_json.schemaContent;
    const nextMockClientTests =
      parsed.data.mockClientTests ?? existing.payload_json.mockClientTests;

    const recomputed =
      schemaChanged || testsChanged
        ? evaluateApiContract({
            schemaContent: nextSchemaContent,
            specFormat: existing.payload_json.specFormat,
            mockClientTests: nextMockClientTests,
          })
        : null;

    const nextCriteriaPassedCount =
      recomputed !== null
        ? recomputed.criteriaPassedCount
        : existing.payload_json.criteriaPassedCount;
    const nextArchitecturalScorePct =
      recomputed !== null
        ? recomputed.architecturalScorePct
        : existing.payload_json.architecturalScorePct;

    const updatedPayload: ApiDesignStudioPayload = {
      ...existing.payload_json,
      linterMode: nextDegraded ? "STATIC_FALLBACK_LINTER" : "LIVE_CONTRACT_LINTER",
      degradedMode: nextDegraded,
      schemaContent: nextSchemaContent,
      mockClientTests: nextMockClientTests,
      criteriaPassedCount: nextCriteriaPassedCount,
      criteriaResults: recomputed ? recomputed.criteriaResults : existing.payload_json.criteriaResults,
      lintLatencyMs: recomputed ? recomputed.lintLatencyMs : existing.payload_json.lintLatencyMs,
      withinLintSla: recomputed ? recomputed.withinLintSla : existing.payload_json.withinLintSla,
      mockTestPassRatePct: recomputed
        ? recomputed.mockTestPassRatePct
        : existing.payload_json.mockTestPassRatePct,
      architecturalScorePct: nextArchitecturalScorePct,
      schemaDigestSha256: recomputed
        ? computeSha256Hex({
            tenantId: ctx.tenantId,
            candidateSessionId: existing.payload_json.candidateSessionId,
            scenarioTitle: existing.payload_json.scenarioTitle,
            specFormat: existing.payload_json.specFormat,
            schemaContent: nextSchemaContent,
            mockClientTests: nextMockClientTests,
            criteriaPassedCount: nextCriteriaPassedCount,
            architecturalScorePct: nextArchitecturalScorePct,
          })
        : existing.payload_json.schemaDigestSha256,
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
    const parsed = DeleteApiDesignStudioSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid API design studio ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `API design studio record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
