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
  buildDegradedMcpResult,
  createMcpSupabaseRepository,
  evaluateMcpPolicyProxy,
  executeMcpToolHandler,
} from "./typed_mcp_server_tool_schema_contract_adapter";
import {
  CreateMcpInvocationSchema,
  DeleteMcpInvocationSchema,
  UpdateMcpInvocationSchema,
  type McpApprovalState,
  type McpExecutionResult,
  type McpInvocationPayload,
  type McpInvocationRow,
} from "./typed_mcp_server_tool_schema_contract_schema";

export const MCP_FEATURE_ID = "R04-F12" as const;
export const MCP_CLOUD_EVENT_TYPE =
  "com.vitatalent.r04.typed_mcp_server_tool_schema_contract.v1" as const;
export const MCP_EVENT_SOURCE =
  "/api/v2/rj_interview/typed-mcp-server-tool-schema-contract" as const;

export interface McpRequestContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface TypedMcpServerServiceDeps {
  repository?: CoreStateRepository<McpInvocationPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface McpCloudEventData {
  featureId: typeof MCP_FEATURE_ID;
  action: "INVOKED" | "REPLAYED" | "APPROVAL_DECIDED" | "UPDATED";
  invocationId: string;
  toolName: McpInvocationPayload["toolName"];
  status: CoreExecutionStatus;
  approvalState: McpApprovalState;
  riskTier: McpInvocationPayload["riskTier"];
  policyProxyOverheadMs: number;
  withinLatencyBudget: boolean;
  version: number;
}

export interface InvokeMcpToolResponse {
  data: McpInvocationRow;
  event: CloudEventEnvelope<McpCloudEventData>;
  replayed: boolean;
}

export interface ListMcpInvocationsResponse {
  data: McpInvocationRow[];
  count: number;
}

export interface GetMcpInvocationResponse {
  data: McpInvocationRow;
}

export interface DecideMcpApprovalResponse {
  data: McpInvocationRow;
  event: CloudEventEnvelope<McpCloudEventData>;
}

export interface RemoveMcpInvocationResponse {
  deleted: true;
  id: string;
}

export class TypedMcpServerService {
  readonly feature_id = MCP_FEATURE_ID;
  readonly event_type = MCP_CLOUD_EVENT_TYPE;

  private readonly repository: CoreStateRepository<McpInvocationPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: TypedMcpServerServiceDeps = {}) {
    this.repository = deps.repository ?? createMcpSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for MCP tool invocations.",
        429,
        {
          remaining: rate.remaining,
          retryAfterSeconds: rate.retryAfterSeconds,
        },
      );
    }
  }

  private createEvent(
    row: McpInvocationRow,
    action: McpCloudEventData["action"],
  ): CloudEventEnvelope<McpCloudEventData> {
    return buildCloudEvent<McpCloudEventData>({
      source: MCP_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        invocationId: row.id,
        toolName: row.payload_json.toolName,
        status: row.status,
        approvalState: row.payload_json.approvalState,
        riskTier: row.payload_json.riskTier,
        policyProxyOverheadMs: row.payload_json.policy.policyProxyOverheadMs,
        withinLatencyBudget: row.payload_json.policy.withinLatencyBudget,
        version: row.version,
      },
    });
  }

  async invokeTool(
    ctx: McpRequestContext,
    rawInput: unknown,
  ): Promise<InvokeMcpToolResponse> {
    this.enforceRateLimit(ctx.tenantId);

    const parsed = CreateMcpInvocationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid MCP tool invocation payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const input = parsed.data;
    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : crypto.randomUUID();

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      idempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        event: this.createEvent(existing, "REPLAYED"),
        replayed: true,
      };
    }

    const policy = evaluateMcpPolicyProxy({
      toolName: input.toolName,
      arguments: input.arguments,
      capabilityToken: input.capabilityToken,
      requireHumanApproval: input.requireHumanApproval,
    });

    let status: CoreExecutionStatus;
    let approvalState: McpApprovalState;
    let executionResult: McpExecutionResult | null;

    if (policy.requiresHumanApproval) {
      status = "PENDING";
      approvalState = "AWAITING_APPROVAL";
      executionResult = null;
    } else if (input.simulateDegraded || this.circuitBreaker.isOpen(ctx.tenantId)) {
      if (input.simulateDegraded) {
        this.circuitBreaker.recordFailure(ctx.tenantId);
      }
      status = "DEGRADED";
      approvalState = "NOT_REQUIRED";
      executionResult = buildDegradedMcpResult({
        toolName: input.toolName,
        tenantId: ctx.tenantId,
        reason: input.simulateDegraded
          ? "Simulated degraded policy proxy execution."
          : "Tenant circuit breaker is currently open.",
      });
    } else {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
      status = "COMPLETED";
      approvalState = "NOT_REQUIRED";
      executionResult = executeMcpToolHandler({
        toolName: input.toolName,
        arguments: input.arguments,
        tenantId: ctx.tenantId,
        actorId: ctx.actorId,
      });
    }

    const id = crypto.randomUUID();
    const payload: McpInvocationPayload = {
      toolName: input.toolName,
      arguments: input.arguments,
      capabilityTokenSha256: policy.capabilityTokenSha256,
      riskTier: policy.riskTier,
      approvalState,
      requireHumanApproval: policy.requiresHumanApproval,
      policy,
      executionResult,
      approvalAudit: null,
    };

    const auditChecksum = computeSha256Hex({
      featureId: this.feature_id,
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
      units_consumed: policy.riskTier === "HIGH_RISK" ? 2 : 1,
      event_type: this.event_type,
      audit_checksum: row.audit_checksum,
    });

    return {
      data: row,
      event: this.createEvent(row, "INVOKED"),
      replayed: false,
    };
  }

  async list(
    ctx: Pick<McpRequestContext, "tenantId">,
    limit = 50,
  ): Promise<ListMcpInvocationsResponse> {
    const clampedLimit = Math.min(Math.max(1, Math.trunc(limit)), 100);
    const data = await this.repository.listByTenant(ctx.tenantId, clampedLimit);
    return {
      data,
      count: data.length,
    };
  }

  async getById(
    ctx: Pick<McpRequestContext, "tenantId">,
    id: string,
  ): Promise<GetMcpInvocationResponse> {
    const parsed = DeleteMcpInvocationSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid MCP invocation identifier.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const row = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `MCP invocation '${parsed.data.id}' not found.`,
        404,
      );
    }

    return { data: row };
  }

  async decideApproval(
    ctx: McpRequestContext,
    rawInput: unknown,
  ): Promise<DecideMcpApprovalResponse> {
    this.enforceRateLimit(ctx.tenantId);

    const parsed = UpdateMcpInvocationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid MCP approval decision payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const input = parsed.data;
    const existing = await this.repository.findById(ctx.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `MCP invocation '${input.id}' not found.`,
        404,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Version conflict for MCP invocation '${input.id}'.`,
        409,
        {
          expectedVersion: input.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const currentPayload = existing.payload_json;
    let nextStatus: CoreExecutionStatus = existing.status;
    let nextApprovalState: McpApprovalState = currentPayload.approvalState;
    let nextExecutionResult: McpExecutionResult | null =
      currentPayload.executionResult;
    let nextApprovalAudit = currentPayload.approvalAudit;
    let eventAction: McpCloudEventData["action"] = "UPDATED";

    if (input.approvalDecision) {
      if (currentPayload.approvalState !== "AWAITING_APPROVAL") {
        throw new DomainError(
          "INVALID_APPROVAL_TRANSITION",
          `Cannot apply approval decision '${input.approvalDecision}' when approvalState is '${currentPayload.approvalState}'.`,
          409,
          { currentApprovalState: currentPayload.approvalState },
        );
      }

      eventAction = "APPROVAL_DECIDED";
      nextApprovalAudit = {
        decision: input.approvalDecision,
        reviewedBy: ctx.actorId,
        reviewedAt: new Date().toISOString(),
        ...(input.reviewerNotes !== undefined
          ? { reviewerNotes: input.reviewerNotes }
          : {}),
      };

      if (input.approvalDecision === "APPROVED") {
        nextApprovalState = "APPROVED";
        if (input.simulateDegraded || this.circuitBreaker.isOpen(ctx.tenantId)) {
          if (input.simulateDegraded) {
            this.circuitBreaker.recordFailure(ctx.tenantId);
          }
          nextStatus = "DEGRADED";
          nextExecutionResult = buildDegradedMcpResult({
            toolName: currentPayload.toolName,
            tenantId: ctx.tenantId,
            reason: input.simulateDegraded
              ? "Simulated degraded execution after human approval."
              : "Tenant circuit breaker is currently open.",
          });
        } else {
          this.circuitBreaker.recordSuccess(ctx.tenantId);
          nextStatus = "COMPLETED";
          nextExecutionResult = executeMcpToolHandler({
            toolName: currentPayload.toolName,
            arguments: currentPayload.arguments,
            tenantId: ctx.tenantId,
            actorId: ctx.actorId,
          });
        }
      } else {
        nextApprovalState = "REJECTED";
        nextStatus = "FAILED";
        nextExecutionResult = null;
      }
    } else if (input.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
      nextStatus = "DEGRADED";
      nextExecutionResult = buildDegradedMcpResult({
        toolName: currentPayload.toolName,
        tenantId: ctx.tenantId,
        reason: "Simulated degraded state transition via update.",
      });
    }

    const updatedPayload: McpInvocationPayload = {
      ...currentPayload,
      approvalState: nextApprovalState,
      executionResult: nextExecutionResult,
      approvalAudit: nextApprovalAudit,
      ...(input.reviewerNotes !== undefined
        ? { reviewerNotes: input.reviewerNotes }
        : {}),
    };

    const nextAuditChecksum = computeSha256Hex({
      featureId: this.feature_id,
      id: existing.id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      version: input.expectedVersion + 1,
      status: nextStatus,
      payload: updatedPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: existing.id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payload_json: updatedPayload,
      audit_checksum: nextAuditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock failed for MCP invocation '${input.id}'.`,
        409,
        { expectedVersion: input.expectedVersion },
      );
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: this.feature_id,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: updated.audit_checksum,
    });

    return {
      data: updated,
      event: this.createEvent(updated, eventAction),
    };
  }

  async remove(
    ctx: Pick<McpRequestContext, "tenantId" | "actorId">,
    rawInput: unknown,
  ): Promise<RemoveMcpInvocationResponse> {
    const normalized =
      typeof rawInput === "string" ? { id: rawInput } : rawInput;
    const parsed = DeleteMcpInvocationSchema.safeParse(normalized);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid MCP invocation deletion request.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const deleted = await this.repository.deleteById(
      ctx.tenantId,
      parsed.data.id,
    );
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `MCP invocation '${parsed.data.id}' not found.`,
        404,
      );
    }

    return {
      deleted: true,
      id: parsed.data.id,
    };
  }
}
