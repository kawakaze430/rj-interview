import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "@/lib/server-auth-guard";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  rerouteAiTrace,
  routeAiRequestWithDlp,
} from "./r38_unified_ai_router_dlp_guardrails_adapter";
import type {
  AiRoutingTracePayload,
  CreateAiRouteInput,
  UpdateAiRouteInput,
} from "./r38_unified_ai_router_dlp_guardrails_schema";

export const F10_EVENT_TYPE =
  "com.vitatalent.r04.r38_unified_ai_router_dlp_guardrails.v1";

export interface AiRouterServiceResult {
  record: CoreStateRow<AiRoutingTracePayload>;
  event: CloudEventEnvelope<AiRoutingTracePayload>;
  replayed: boolean;
}

export class R38UnifiedAiRouterService {
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(
    private readonly deps: {
      repository: CoreStateRepository<AiRoutingTracePayload>;
      circuitBreaker?: TenantCircuitBreaker;
      rateLimiter?: TenantTokenBucketLimiter;
    },
  ) {
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async route(
    principal: AuthenticatedPrincipal,
    input: CreateAiRouteInput,
    idempotencyKey: string,
  ): Promise<AiRouterServiceResult> {
    const rate = this.rateLimiter.consume(principal.tenantId);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for R38 AI Router.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }

    const existing = await this.deps.repository.findByIdempotencyKey(
      principal.tenantId,
      idempotencyKey,
    );
    if (existing) {
      return {
        record: existing,
        event: buildCloudEvent({
          source: "/api/v2/rj_interview/r38-unified-ai-router-dlp-guardrails",
          type: F10_EVENT_TYPE,
          subject: existing.id,
          tenantId: principal.tenantId,
          auditChecksum: existing.audit_checksum,
          data: existing.payload_json,
        }),
        replayed: true,
      };
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const payload = routeAiRequestWithDlp(
      input,
      degraded,
      degraded ? "SES-2 local deterministic model fallback active" : undefined,
    );
    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: principal.tenantId,
      idempotencyKey,
      selectedModel: payload.selectedModel.model,
      dlpRedacted: payload.dlpRedacted,
    });

    const record = await this.deps.repository.insert({
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: idempotencyKey,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.deps.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: "R04-F10",
      resource_id: record.id,
      units_consumed: 1,
      event_type: F10_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    return {
      record,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/r38-unified-ai-router-dlp-guardrails",
        type: F10_EVENT_TYPE,
        subject: record.id,
        tenantId: principal.tenantId,
        auditChecksum,
        data: record.payload_json,
      }),
      replayed: false,
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
  ): Promise<CoreStateRow<AiRoutingTracePayload>[]> {
    return this.deps.repository.listByTenant(principal.tenantId, limit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<AiRoutingTracePayload>> {
    const row = await this.deps.repository.findById(principal.tenantId, id);
    if (!row) {
      throw new DomainError("NOT_FOUND", "AI routing trace not found.", 404);
    }
    return row;
  }

  async updateTrace(
    principal: AuthenticatedPrincipal,
    input: UpdateAiRouteInput,
  ): Promise<AiRouterServiceResult> {
    const existing = await this.deps.repository.findById(principal.tenantId, input.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", "AI routing trace not found.", 404);
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const nextPayload = rerouteAiTrace(
      existing.payload_json,
      input,
      degraded,
      degraded ? "SES-2 local deterministic model fallback active" : undefined,
    );
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: principal.tenantId,
      prevChecksum: existing.audit_checksum,
      version: input.expectedVersion + 1,
      selectedModel: nextPayload.selectedModel.model,
    });

    const updated = await this.deps.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}.`,
        409,
      );
    }

    return {
      record: updated,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/r38-unified-ai-router-dlp-guardrails",
        type: F10_EVENT_TYPE,
        subject: updated.id,
        tenantId: principal.tenantId,
        auditChecksum,
        data: updated.payload_json,
      }),
      replayed: false,
    };
  }

  async remove(principal: AuthenticatedPrincipal, id: string): Promise<void> {
    const deleted = await this.deps.repository.deleteById(principal.tenantId, id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", "AI routing trace not found.", 404);
    }
  }
}
