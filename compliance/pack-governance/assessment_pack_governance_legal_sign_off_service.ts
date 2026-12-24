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
  buildPackGovernancePayload,
  createPackGovernanceSupabaseRepository,
  evaluateApprovalGates,
} from "./assessment_pack_governance_legal_sign_off_adapter";
import {
  CreatePackGovernanceSchema,
  DeletePackGovernanceSchema,
  PACK_GOVERNANCE_EVENT_SOURCE,
  PACK_GOVERNANCE_EVENT_TYPE,
  PACK_GOVERNANCE_FEATURE_ID,
  UpdatePackGovernanceSchema,
  type PackGovernancePayload,
  type PackGovernanceRow,
} from "./assessment_pack_governance_legal_sign_off_schema";

export interface PackGovernanceContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface PackGovernanceServiceDeps {
  repository?: CoreStateRepository<PackGovernancePayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class AssessmentPackGovernanceService {
  readonly feature_id = PACK_GOVERNANCE_FEATURE_ID;
  readonly event_type = PACK_GOVERNANCE_EVENT_TYPE;

  private readonly repository: CoreStateRepository<PackGovernancePayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: PackGovernanceServiceDeps = {}) {
    this.repository = deps.repository ?? createPackGovernanceSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for assessment pack governance.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: PackGovernanceRow,
    action: "GOVERNED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: PACK_GOVERNANCE_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        packKey: row.payload_json.packKey,
        packVersionTag: row.payload_json.packVersionTag,
        executableInProd: row.payload_json.executableInProd,
        version: row.version,
      },
    });
  }

  async submit(ctx: PackGovernanceContext, rawInput: unknown): Promise<{
    data: PackGovernanceRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreatePackGovernanceSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid pack governance payload.", 400, {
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
    const payload = buildPackGovernancePayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.approvals.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "GOVERNED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<PackGovernanceRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<PackGovernanceRow> {
    const parsed = DeletePackGovernanceSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid pack governance ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Pack governance '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: PackGovernanceContext, rawInput: unknown): Promise<{
    data: PackGovernanceRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdatePackGovernanceSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid pack governance update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Pack governance '${parsed.data.id}' not found.`, 404);
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const nextApprovals = parsed.data.approvals ?? existing.payload_json.approvals;
    const gate = evaluateApprovalGates(nextApprovals);
    const wantPublish = parsed.data.publishToProd ?? existing.payload_json.executableInProd;
    if (wantPublish && !gate.allGatesApproved) {
      throw new DomainError(
        "UNAPPROVED_PACK_EXECUTION_BLOCKED",
        `Cannot publish pack '${existing.payload_json.packKey}' to prod; missing: ${gate.missingApprovalRoles.join(", ")}.`,
        400,
        { missingApprovalRoles: gate.missingApprovalRoles },
      );
    }

    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const executableInProd = !nextDegraded && wantPublish && gate.allGatesApproved;

    const updatedPayload: PackGovernancePayload = {
      ...existing.payload_json,
      governanceMode: nextDegraded ? "DRAFT_ONLY_FALLBACK" : "R22_APPROVAL_GATE",
      approvals: nextApprovals,
      missingApprovalRoles: gate.missingApprovalRoles,
      allGatesApproved: gate.allGatesApproved,
      executableInProd,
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
    const parsed = DeletePackGovernanceSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid pack governance ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Pack governance '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
