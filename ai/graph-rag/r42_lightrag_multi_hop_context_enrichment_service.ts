import crypto from "node:crypto";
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
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import { runLightRagEnrichment } from "./r42_lightrag_multi_hop_context_enrichment_adapter";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  TABLE_NAME,
  type EnrichGraphRequest,
  type GraphEnrichmentEventData,
  type GraphEnrichmentExecutionResult,
  type GraphEnrichmentPayload,
  type UpdateGraphEnrichmentRequest,
} from "./r42_lightrag_multi_hop_context_enrichment_schema";

export interface GraphRagServiceDependencies {
  repository?: CoreStateRepository<GraphEnrichmentPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  now?: () => Date;
}

function buildEnrichmentCloudEvent(
  row: CoreStateRow<GraphEnrichmentPayload>,
): CloudEventEnvelope<GraphEnrichmentEventData> {
  return buildCloudEvent<GraphEnrichmentEventData>({
    source: EVENT_SOURCE,
    type: EVENT_TYPE,
    subject: row.id,
    tenantId: row.tenant_id,
    auditChecksum: row.audit_checksum,
    data: {
      featureId: FEATURE_ID,
      resourceId: row.id,
      mode: row.payload_json.mode,
      degraded: row.payload_json.degraded,
      entityCount: row.payload_json.entityCount,
      edgeCount: row.payload_json.edgeCount,
      cyclesDetected: row.payload_json.cyclesDetected,
      queryLatencyMs: row.payload_json.queryLatencyMs,
      withinGraphSla: row.payload_json.withinGraphSla,
      graphFingerprint: row.payload_json.graphFingerprint,
    },
  });
}

export class LightRagMultiHopContextEnrichmentService {
  private readonly repository: CoreStateRepository<GraphEnrichmentPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;
  private readonly now: () => Date;

  constructor(deps: GraphRagServiceDependencies = {}) {
    this.repository =
      deps.repository ??
      createSupabaseStateRepository<GraphEnrichmentPayload>(TABLE_NAME);
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
    this.now = deps.now ?? (() => new Date());
  }

  private assertRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1, this.now().getTime());
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for LightRAG graph enrichment.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  async list(
    tenantId: string,
    limit = 50,
  ): Promise<CoreStateRow<GraphEnrichmentPayload>[]> {
    return this.repository.listByTenant(tenantId, limit);
  }

  async getById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<GraphEnrichmentPayload>> {
    const row = await this.repository.findById(tenantId, id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Graph enrichment record '${id}' was not found.`,
        404,
      );
    }
    return row;
  }

  async enrich(input: {
    tenantId: string;
    actorId: string;
    request: EnrichGraphRequest;
    idempotencyKey?: string;
  }): Promise<GraphEnrichmentExecutionResult> {
    this.assertRateLimit(input.tenantId);

    const effectiveIdempotencyKey =
      input.idempotencyKey?.trim() ||
      input.request.idempotencyKey?.trim() ||
      computeSha256Hex({
        featureId: FEATURE_ID,
        tenantId: input.tenantId,
        query: input.request.query,
        documents: input.request.documents,
        seedEntities: input.request.seedEntities,
        seedEdges: input.request.seedEdges,
        maxHops: input.request.maxHops,
        topK: input.request.topK,
        simulateDegraded: input.request.simulateDegraded,
      });

    const existing = await this.repository.findByIdempotencyKey(
      input.tenantId,
      effectiveIdempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        event: buildEnrichmentCloudEvent(existing),
        replayed: true,
      };
    }

    const circuitOpen = this.circuitBreaker.isOpen(
      input.tenantId,
      this.now().getTime(),
    );
    const degradedReason = circuitOpen
      ? "CIRCUIT_BREAKER_OPEN"
      : input.request.simulateDegraded
        ? "SIMULATED_DEGRADED_MODE"
        : null;

    let payload: GraphEnrichmentPayload;
    try {
      payload = runLightRagEnrichment(input.request, {
        degradedReason,
        now: this.now,
      });
      if (!circuitOpen && !input.request.simulateDegraded) {
        this.circuitBreaker.recordSuccess(input.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(input.tenantId, this.now().getTime());
      throw error;
    }

    const resourceId = crypto.randomUUID();
    const status = payload.degraded ? "DEGRADED" : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      featureId: FEATURE_ID,
      resourceId,
      tenantId: input.tenantId,
      actorId: input.actorId,
      idempotencyKey: effectiveIdempotencyKey,
      status,
      graphFingerprint: payload.graphFingerprint,
      entityCount: payload.entityCount,
      edgeCount: payload.edgeCount,
      cyclesDetected: payload.cyclesDetected,
    });

    const row = await this.repository.insert({
      id: resourceId,
      tenant_id: input.tenantId,
      actor_id: input.actorId,
      idempotency_key: effectiveIdempotencyKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.repository.recordUsage({
      tenant_id: input.tenantId,
      actor_id: input.actorId,
      feature_id: FEATURE_ID,
      resource_id: row.id,
      units_consumed: Math.max(1, payload.visitedNodeCount),
      event_type: EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    return {
      data: row,
      event: buildEnrichmentCloudEvent(row),
      replayed: false,
    };
  }

  async update(input: {
    tenantId: string;
    actorId: string;
    request: UpdateGraphEnrichmentRequest;
  }): Promise<GraphEnrichmentExecutionResult> {
    this.assertRateLimit(input.tenantId);

    const existing = await this.repository.findById(
      input.tenantId,
      input.request.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Graph enrichment record '${input.request.id}' was not found.`,
        404,
      );
    }

    if (existing.version !== input.request.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Optimistic lock conflict: record version does not match expectedVersion.",
        409,
        {
          currentVersion: existing.version,
          expectedVersion: input.request.expectedVersion,
        },
      );
    }

    const previousInput = existing.payload_json.inputSnapshot;
    const mergedRequest: EnrichGraphRequest = {
      query: input.request.query ?? previousInput.query,
      documents: input.request.documents ?? previousInput.documents,
      seedEntities: input.request.seedEntities ?? previousInput.seedEntities,
      seedEdges: input.request.seedEdges ?? previousInput.seedEdges,
      maxHops: input.request.maxHops ?? previousInput.maxHops,
      topK: input.request.topK ?? previousInput.topK,
      simulateDegraded:
        input.request.simulateDegraded ?? previousInput.simulateDegraded,
    };

    const circuitOpen = this.circuitBreaker.isOpen(
      input.tenantId,
      this.now().getTime(),
    );
    const degradedReason = circuitOpen
      ? "CIRCUIT_BREAKER_OPEN"
      : mergedRequest.simulateDegraded
        ? "SIMULATED_DEGRADED_MODE"
        : null;

    let payload: GraphEnrichmentPayload;
    try {
      payload = runLightRagEnrichment(mergedRequest, {
        degradedReason,
        now: this.now,
      });
      if (!circuitOpen && !mergedRequest.simulateDegraded) {
        this.circuitBreaker.recordSuccess(input.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(input.tenantId, this.now().getTime());
      throw error;
    }

    const status = payload.degraded ? "DEGRADED" : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      featureId: FEATURE_ID,
      resourceId: existing.id,
      tenantId: input.tenantId,
      actorId: input.actorId,
      version: input.request.expectedVersion + 1,
      status,
      graphFingerprint: payload.graphFingerprint,
      entityCount: payload.entityCount,
      edgeCount: payload.edgeCount,
      cyclesDetected: payload.cyclesDetected,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: input.tenantId,
      id: existing.id,
      expectedVersion: input.request.expectedVersion,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Optimistic lock conflict while updating graph enrichment record.",
        409,
        {
          expectedVersion: input.request.expectedVersion,
        },
      );
    }

    await this.repository.recordUsage({
      tenant_id: input.tenantId,
      actor_id: input.actorId,
      feature_id: FEATURE_ID,
      resource_id: updated.id,
      units_consumed: Math.max(1, payload.visitedNodeCount),
      event_type: EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    return {
      data: updated,
      event: buildEnrichmentCloudEvent(updated),
      replayed: false,
    };
  }

  async remove(input: {
    tenantId: string;
    id: string;
  }): Promise<{ deleted: true; id: string }> {
    this.assertRateLimit(input.tenantId);

    const deleted = await this.repository.deleteById(input.tenantId, input.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Graph enrichment record '${input.id}' was not found.`,
        404,
      );
    }

    return { deleted: true, id: input.id };
  }
}

export function createLightRagMultiHopContextEnrichmentService(
  deps: GraphRagServiceDependencies = {},
): LightRagMultiHopContextEnrichmentService {
  return new LightRagMultiHopContextEnrichmentService(deps);
}
