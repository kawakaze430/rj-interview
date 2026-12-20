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
  buildAuditChainEntry,
  buildSsoScimSyncPayload,
  createSsoScimSupabaseRepository,
  mapScimGroupsToRebacTuples,
} from "./sso_saml_oidc_scim_immutable_audit_log_adapter";
import {
  CreateSsoScimSyncSchema,
  DeleteSsoScimSyncSchema,
  SCIM_PROPAGATION_SLA_MS,
  SSO_SCIM_EVENT_SOURCE,
  SSO_SCIM_EVENT_TYPE,
  SSO_SCIM_FEATURE_ID,
  UpdateSsoScimSyncSchema,
  type SsoScimSyncPayload,
  type SsoScimSyncRow,
} from "./sso_saml_oidc_scim_immutable_audit_log_schema";

export interface SsoScimContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface SsoScimServiceDeps {
  repository?: CoreStateRepository<SsoScimSyncPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class SsoScimAuditService {
  readonly feature_id = SSO_SCIM_FEATURE_ID;
  readonly event_type = SSO_SCIM_EVENT_TYPE;

  private readonly repository: CoreStateRepository<SsoScimSyncPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: SsoScimServiceDeps = {}) {
    this.repository = deps.repository ?? createSsoScimSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for SSO/SCIM synchronization.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: SsoScimSyncRow,
    action: "SYNCED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: SSO_SCIM_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        protocol: row.payload_json.protocol,
        syncMode: row.payload_json.syncMode,
        tupleCount: row.payload_json.tupleCount,
        auditEntryHashHex: row.payload_json.auditChain.entryHashHex,
        version: row.version,
      },
    });
  }

  async sync(ctx: SsoScimContext, rawInput: unknown): Promise<{
    data: SsoScimSyncRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateSsoScimSyncSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid SSO/SCIM sync payload.", 400, {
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
    const payload = buildSsoScimSyncPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, payload.tupleCount),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "SYNCED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<SsoScimSyncRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<SsoScimSyncRow> {
    const parsed = DeleteSsoScimSyncSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid SSO/SCIM sync ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `SSO/SCIM sync record '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: SsoScimContext, rawInput: unknown): Promise<{
    data: SsoScimSyncRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateSsoScimSyncSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid SSO/SCIM update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `SSO/SCIM sync record '${parsed.data.id}' not found.`, 404);
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const startNs = process.hrtime.bigint();
    const nextDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const nextTuples = parsed.data.scimGroups
      ? nextDegraded
        ? []
        : mapScimGroupsToRebacTuples(ctx.tenantId, parsed.data.scimGroups)
      : existing.payload_json.rebacTuples;

    const nextAuditChain = buildAuditChainEntry({
      tenantId: ctx.tenantId,
      protocol: existing.payload_json.protocol,
      idpEntityId: existing.payload_json.idpEntityId,
      sequenceNumber: existing.payload_json.auditChain.sequenceNumber + 1,
      previousHashHex: existing.payload_json.auditChain.entryHashHex,
      tupleDigests: nextTuples.map((t) => t.tupleDigestHex),
      degradedMode: nextDegraded,
    });

    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    const propagationLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

    const updatedPayload: SsoScimSyncPayload = {
      ...existing.payload_json,
      enforceSignedAssertions:
        parsed.data.enforceSignedAssertions ?? existing.payload_json.enforceSignedAssertions,
      syncMode: nextDegraded ? "READ_ONLY_LOCAL_CACHE" : "ATOMIC_REBAC_PROPAGATION",
      groupCount: parsed.data.scimGroups?.length ?? existing.payload_json.groupCount,
      tupleCount: nextTuples.length,
      rebacTuples: nextTuples,
      auditChain: nextAuditChain,
      propagationLatencyMs,
      withinPropagationSla: propagationLatencyMs < SCIM_PROPAGATION_SLA_MS,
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
    const parsed = DeleteSsoScimSyncSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid SSO/SCIM sync ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `SSO/SCIM sync record '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
