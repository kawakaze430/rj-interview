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
  buildEnterpriseMcpServerPayload,
  computeR08AuditLogHashSha256,
  createEnterpriseMcpServerSupabaseRepository,
  enforceMcpToolPolicy,
} from "./enterprise_assessment_mcp_server_p3_p7_adapter";
import {
  CreateEnterpriseMcpServerSchema,
  DeleteEnterpriseMcpServerSchema,
  ENTERPRISE_MCP_SERVER_EVENT_SOURCE,
  ENTERPRISE_MCP_SERVER_EVENT_TYPE,
  ENTERPRISE_MCP_SERVER_FEATURE_ID,
  UpdateEnterpriseMcpServerSchema,
  type EnterpriseMcpServerPayload,
  type EnterpriseMcpServerRow,
} from "./enterprise_assessment_mcp_server_p3_p7_schema";

export interface EnterpriseMcpServerContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface EnterpriseMcpServerListOptions {
  status?: CoreExecutionStatus;
  search?: string;
}

export interface EnterpriseMcpServerServiceDeps {
  repository?: CoreStateRepository<EnterpriseMcpServerPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class EnterpriseAssessmentMcpServerService {
  readonly feature_id = ENTERPRISE_MCP_SERVER_FEATURE_ID;
  readonly event_type = ENTERPRISE_MCP_SERVER_EVENT_TYPE;

  private readonly repository: CoreStateRepository<EnterpriseMcpServerPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: EnterpriseMcpServerServiceDeps = {}) {
    this.repository = deps.repository ?? createEnterpriseMcpServerSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for enterprise assessment MCP server.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: EnterpriseMcpServerRow,
    action: "EVALUATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: ENTERPRISE_MCP_SERVER_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        agentClientId: row.payload_json.agentClientId,
        oauthScope: row.payload_json.oauthScope,
        toolName: row.payload_json.toolName,
        humanGateApproved: row.payload_json.humanGateApproved,
        mcpServerMode: row.payload_json.mcpServerMode,
        r08AuditLogHashSha256: row.payload_json.r08AuditLogHashSha256,
        version: row.version,
      },
    });
  }

  async invoke(
    ctx: EnterpriseMcpServerContext,
    rawInput: unknown,
  ): Promise<{
    data: EnterpriseMcpServerRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateEnterpriseMcpServerSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid enterprise assessment MCP server payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const policy = enforceMcpToolPolicy({
      toolName: parsed.data.toolName,
      oauthScope: parsed.data.oauthScope,
      toolArguments: parsed.data.toolArguments,
      humanGateApproved: parsed.data.humanGateApproved,
    });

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
    const payload = buildEnterpriseMcpServerPayload(
      parsed.data,
      policy,
      ctx.tenantId,
      ctx.actorId,
      degraded,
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

    return { data: row, event: this.makeEvent(row, "EVALUATED"), replayed: false };
  }

  async list(
    tenantId: string,
    limit = 50,
    options?: EnterpriseMcpServerListOptions,
  ): Promise<EnterpriseMcpServerRow[]> {
    const normalizedLimit = Math.min(Math.max(1, limit), 100);
    const normalizedOptions =
      options &&
      (options.status !== undefined || (options.search !== undefined && options.search.length > 0))
        ? {
            ...(options.status !== undefined ? { status: options.status } : {}),
            ...(options.search !== undefined && options.search.length > 0
              ? { search: options.search }
              : {}),
          }
        : undefined;
    return this.repository.listByTenant(tenantId, normalizedLimit, normalizedOptions);
  }

  async getById(tenantId: string, id: string): Promise<EnterpriseMcpServerRow> {
    const parsed = DeleteEnterpriseMcpServerSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid enterprise MCP server record ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Enterprise MCP server record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(
    ctx: EnterpriseMcpServerContext,
    rawInput: unknown,
  ): Promise<{
    data: EnterpriseMcpServerRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateEnterpriseMcpServerSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid enterprise assessment MCP server update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Enterprise MCP server record '${parsed.data.id}' not found.`,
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
    const nextHumanGateApproved =
      parsed.data.humanGateApproved !== undefined
        ? parsed.data.humanGateApproved
        : existing.payload_json.humanGateApproved;
    const nextReviewerNotes =
      parsed.data.reviewerNotes !== undefined
        ? parsed.data.reviewerNotes
        : existing.payload_json.reviewerNotes;

    if (existing.payload_json.requiresHumanGate && !nextHumanGateApproved) {
      throw new DomainError(
        "HUMAN_GATE_REQUIRED",
        `Human gate approval is required before executing tool '${existing.payload_json.toolName}'.`,
        403,
        { toolName: existing.payload_json.toolName },
      );
    }

    const r08AuditLogHashSha256 = computeR08AuditLogHashSha256({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      agentClientId: existing.payload_json.agentClientId,
      oauthScope: existing.payload_json.oauthScope,
      toolName: existing.payload_json.toolName,
      toolArguments: existing.payload_json.toolArguments,
      humanGateApproved: nextHumanGateApproved,
      degradedMode: nextDegraded,
      reviewerNotes: nextReviewerNotes,
    });

    const updatedPayload: EnterpriseMcpServerPayload = {
      ...existing.payload_json,
      humanGateApproved: nextHumanGateApproved,
      degradedMode: nextDegraded,
      mcpServerMode: nextDegraded ? "READ_ONLY_SAFE_FALLBACK" : "R22_SCOPED_MCP_ACTIVE",
      schemaValidated: true,
      scopeVerified: true,
      humanGateEnforced: true,
      autonomousRejectionsBlockedCount: 0,
      r08AuditLogHashSha256,
      reviewerNotes: nextReviewerNotes,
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
    const parsed = DeleteEnterpriseMcpServerSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid enterprise MCP server record ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Enterprise MCP server record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
