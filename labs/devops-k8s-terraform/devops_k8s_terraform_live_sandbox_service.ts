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
  buildDevOpsSandboxPayload,
  createDevOpsSandboxSupabaseRepository,
  scoreInfraChecks,
} from "./devops_k8s_terraform_live_sandbox_adapter";
import {
  CreateDevOpsSandboxSchema,
  DeleteDevOpsSandboxSchema,
  DEVOPS_SANDBOX_EVENT_SOURCE,
  DEVOPS_SANDBOX_EVENT_TYPE,
  DEVOPS_SANDBOX_FEATURE_ID,
  UpdateDevOpsSandboxSchema,
  type DevOpsSandboxPayload,
  type DevOpsSandboxRow,
} from "./devops_k8s_terraform_live_sandbox_schema";

export interface DevOpsSandboxContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface DevOpsSandboxServiceDeps {
  repository?: CoreStateRepository<DevOpsSandboxPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class DevOpsK8sTerraformSandboxService {
  readonly feature_id = DEVOPS_SANDBOX_FEATURE_ID;
  readonly event_type = DEVOPS_SANDBOX_EVENT_TYPE;

  private readonly repository: CoreStateRepository<DevOpsSandboxPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: DevOpsSandboxServiceDeps = {}) {
    this.repository = deps.repository ?? createDevOpsSandboxSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for DevOps sandbox.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: DevOpsSandboxRow,
    action: "GRADED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: DEVOPS_SANDBOX_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        candidateSessionId: row.payload_json.candidateSessionId,
        sandboxMode: row.payload_json.sandboxMode,
        infraScorePct: row.payload_json.infraScorePct,
        networkIsolated: row.payload_json.networkIsolated,
        version: row.version,
      },
    });
  }

  async evaluate(ctx: DevOpsSandboxContext, rawInput: unknown): Promise<{
    data: DevOpsSandboxRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateDevOpsSandboxSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid DevOps sandbox payload.", 400, {
        issues: parsed.error.issues,
      });
    }
    if (!parsed.data.networkIsolated) {
      throw new DomainError(
        "NETWORK_ISOLATION_REQUIRED",
        "Ephemeral k3s sandbox must be 100% network-isolated.",
        400,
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
    const payload = buildDevOpsSandboxPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.checksTotal),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "GRADED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<DevOpsSandboxRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<DevOpsSandboxRow> {
    const parsed = DeleteDevOpsSandboxSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid DevOps sandbox ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `DevOps sandbox '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: DevOpsSandboxContext, rawInput: unknown): Promise<{
    data: DevOpsSandboxRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateDevOpsSandboxSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid DevOps sandbox update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `DevOps sandbox '${parsed.data.id}' not found.`, 404);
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
    const nextChecks = parsed.data.checks ?? existing.payload_json.checks;
    const nextDrift =
      parsed.data.terraformDriftCount ?? existing.payload_json.terraformDriftCount;
    const scored = scoreInfraChecks(nextChecks, nextDrift);

    const updatedPayload: DevOpsSandboxPayload = {
      ...existing.payload_json,
      sandboxMode: nextDegraded ? "STATIC_IAC_PLAN_FALLBACK" : "DAYTONA_K3S_ISOLATED",
      terraformDriftCount: nextDrift,
      checks: nextChecks,
      checksTotal: scored.checksTotal,
      checksPassed: scored.checksPassed,
      criticalFailuresCount: scored.criticalFailuresCount,
      infraScorePct: scored.infraScorePct,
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
    const parsed = DeleteDevOpsSandboxSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid DevOps sandbox ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `DevOps sandbox '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
