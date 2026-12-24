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
  buildFederationLinkPayload,
  createFederationSupabaseRepository,
  negotiateCapabilities,
} from "./cross_org_federated_sharing_data_marketplace_adapter";
import {
  CreateFederationLinkSchema,
  DeleteFederationLinkSchema,
  FEDERATION_EVENT_SOURCE,
  FEDERATION_EVENT_TYPE,
  FEDERATION_FEATURE_ID,
  UpdateFederationLinkSchema,
  type FederationLinkPayload,
  type FederationLinkRow,
} from "./cross_org_federated_sharing_data_marketplace_schema";

export interface FederationContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface FederationServiceDeps {
  repository?: CoreStateRepository<FederationLinkPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class CrossOrgFederationService {
  readonly feature_id = FEDERATION_FEATURE_ID;
  readonly event_type = FEDERATION_EVENT_TYPE;

  private readonly repository: CoreStateRepository<FederationLinkPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: FederationServiceDeps = {}) {
    this.repository = deps.repository ?? createFederationSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for cross-org federation.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: FederationLinkRow,
    action: "NEGOTIATED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: FEDERATION_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        peerOrgId: row.payload_json.peerOrgId,
        federationMode: row.payload_json.federationMode,
        negotiatedCapabilities: row.payload_json.negotiatedCapabilities,
        handshakeVerified: row.payload_json.handshakeVerified,
        version: row.version,
      },
    });
  }

  async negotiate(ctx: FederationContext, rawInput: unknown): Promise<{
    data: FederationLinkRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateFederationLinkSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid federation link payload.", 400, {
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

    const basePayload = buildFederationLinkPayload(parsed.data, ctx.tenantId, degraded);
    const handshakeDegraded = !degraded && !basePayload.handshakeVerified;
    const status: CoreExecutionStatus =
      degraded || !basePayload.handshakeVerified ? "DEGRADED" : "COMPLETED";
    const payload: FederationLinkPayload = handshakeDegraded
      ? {
          ...basePayload,
          federationMode: "LOCAL_CATALOG_ONLY_FALLBACK",
          degradedMode: true,
        }
      : basePayload;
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

    return { data: row, event: this.makeEvent(row, "NEGOTIATED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<FederationLinkRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<FederationLinkRow> {
    const parsed = DeleteFederationLinkSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid federation link ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Federation link '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: FederationContext, rawInput: unknown): Promise<{
    data: FederationLinkRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateFederationLinkSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid federation update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Federation link '${parsed.data.id}' not found.`, 404);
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
    const capResult =
      parsed.data.localOfferedCapabilities && parsed.data.peerRequestedCapabilities
        ? negotiateCapabilities(
            parsed.data.localOfferedCapabilities,
            parsed.data.peerRequestedCapabilities,
          )
        : {
            negotiated: existing.payload_json.negotiatedCapabilities,
            rejected: existing.payload_json.rejectedCapabilities,
          };

    const capabilitiesChanged = Boolean(
      parsed.data.localOfferedCapabilities && parsed.data.peerRequestedCapabilities,
    );
    const prevCapsSorted = [...existing.payload_json.negotiatedCapabilities].sort().join(",");
    const nextCapsSorted = [...capResult.negotiated].sort().join(",");
    const negotiatedChanged = capabilitiesChanged && prevCapsSorted !== nextCapsSorted;
    const hasHandshakeSecret = Boolean(process.env.FEDERATION_HANDSHAKE_SECRET?.trim());
    const nextHandshakeVerified =
      nextDegraded || (negotiatedChanged && hasHandshakeSecret)
        ? false
        : existing.payload_json.handshakeVerified;
    const effectiveDegraded = nextDegraded || !nextHandshakeVerified;
    const nextStatus: CoreExecutionStatus = effectiveDegraded ? "DEGRADED" : "COMPLETED";

    const updatedPayload: FederationLinkPayload = {
      ...existing.payload_json,
      trustTier: parsed.data.trustTier ?? existing.payload_json.trustTier,
      federationMode: effectiveDegraded ? "LOCAL_CATALOG_ONLY_FALLBACK" : "NEGOTIATED_ACTIVE",
      negotiatedCapabilities: effectiveDegraded ? [] : capResult.negotiated,
      rejectedCapabilities: capResult.rejected,
      handshakeVerified: nextHandshakeVerified,
      degradedMode: effectiveDegraded,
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
    const parsed = DeleteFederationLinkSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid federation link ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Federation link '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
