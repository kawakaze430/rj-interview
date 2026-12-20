import crypto from "node:crypto";
import {
  buildCloudEvent,
  canonicalJson,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  createCrdtPresenceAdapter,
  type CrdtPresencePersistenceAdapter,
} from "./r11_crdt_multiplayer_co_editing_presence_adapter";
import {
  MAX_CONCURRENT_EDITORS,
  PROPAGATION_SLA_MS,
  R04_F22_EVENT_SOURCE,
  R04_F22_EVENT_TYPE,
  R04_F22_FEATURE_ID,
  type CrdtDeltaOperation,
  type CrdtSnapshotPayload,
  type CrdtVectorClock,
  type CreateCrdtSnapshotInput,
  type PatchCrdtSnapshotInput,
  type PresenceEditor,
} from "./r11_crdt_multiplayer_co_editing_presence_schema";

export interface CrdtActorContext {
  tenantId: string;
  actorId: string;
}

export interface CrdtCreateContext extends CrdtActorContext {
  idempotencyKey: string;
}

export interface CrdtRateLimitMeta {
  remaining: number;
  retryAfterSeconds: number;
}

export interface CrdtMutationResult {
  row: CoreStateRow<CrdtSnapshotPayload>;
  replayed: boolean;
  event: CloudEventEnvelope<CrdtSnapshotPayload>;
  rateLimit: CrdtRateLimitMeta;
}

export interface CrdtDeleteResult {
  deleted: true;
  id: string;
  event: CloudEventEnvelope<{
    featureId: typeof R04_F22_FEATURE_ID;
    snapshotId: string;
    deletedAt: string;
  }>;
  rateLimit: CrdtRateLimitMeta;
}

export interface CrdtServiceDeps {
  repository?: CoreStateRepository<CrdtSnapshotPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

/**
 * Yjs-compatible state-vector merge: element-wise maximum clock per clientId,
 * also incorporating any operation Lamport clocks for consistency.
 */
export function mergeStateVectors(
  base: CrdtVectorClock,
  incoming?: CrdtVectorClock,
  operations: readonly CrdtDeltaOperation[] = [],
): CrdtVectorClock {
  const merged = new Map<string, number>();

  for (const [clientId, clock] of Object.entries(base)) {
    merged.set(clientId, Math.max(merged.get(clientId) ?? 0, clock));
  }

  if (incoming) {
    for (const [clientId, clock] of Object.entries(incoming)) {
      merged.set(clientId, Math.max(merged.get(clientId) ?? 0, clock));
    }
  }

  for (const op of operations) {
    merged.set(
      op.clientId,
      Math.max(merged.get(op.clientId) ?? 0, op.lamportClock),
    );
  }

  const sortedKeys = Array.from(merged.keys()).sort();
  const result: CrdtVectorClock = {};
  for (const key of sortedKeys) {
    result[key] = merged.get(key) ?? 0;
  }
  return result;
}

/**
 * Deterministic Lamport total-order merge of CRDT delta operations, deduplicated by opId.
 */
export function mergeDeltaOperations(
  existing: readonly CrdtDeltaOperation[],
  incoming: readonly CrdtDeltaOperation[],
): CrdtDeltaOperation[] {
  const byOpId = new Map<string, CrdtDeltaOperation>();
  for (const op of existing) {
    byOpId.set(op.opId, op);
  }
  for (const op of incoming) {
    byOpId.set(op.opId, op);
  }
  return Array.from(byOpId.values()).sort((a, b) => {
    if (a.lamportClock !== b.lamportClock) {
      return a.lamportClock - b.lamportClock;
    }
    const clientCmp = a.clientId.localeCompare(b.clientId);
    if (clientCmp !== 0) return clientCmp;
    return a.opId.localeCompare(b.opId);
  });
}

export function computeLamportClock(
  stateVector: CrdtVectorClock,
  operations: readonly CrdtDeltaOperation[],
): number {
  let maxClock = 0;
  for (const clock of Object.values(stateVector)) {
    if (clock > maxClock) maxClock = clock;
  }
  for (const op of operations) {
    if (op.lamportClock > maxClock) maxClock = op.lamportClock;
  }
  return maxClock;
}

/**
 * Merges active presence editors, enforcing the 25-concurrent-editor cap.
 */
export function mergePresenceRoster(
  existing: readonly PresenceEditor[],
  incoming: readonly PresenceEditor[],
  removeClientIds: readonly string[],
  nowIso: string,
): PresenceEditor[] {
  const removed = new Set(removeClientIds);
  const roster = new Map<string, PresenceEditor>();

  for (const editor of existing) {
    if (!removed.has(editor.clientId)) {
      roster.set(editor.clientId, editor);
    }
  }

  for (const editor of incoming) {
    if (!removed.has(editor.clientId)) {
      roster.set(editor.clientId, {
        ...editor,
        lastSeenAt: editor.lastSeenAt ?? nowIso,
      });
    }
  }

  if (roster.size > MAX_CONCURRENT_EDITORS) {
    throw new DomainError(
      "PRESENCE_CAPACITY_EXCEEDED",
      `Concurrent editor limit (${MAX_CONCURRENT_EDITORS}) exceeded.`,
      409,
      {
        maxConcurrentEditors: MAX_CONCURRENT_EDITORS,
        attemptedCount: roster.size,
      },
    );
  }

  return Array.from(roster.values()).sort((a, b) =>
    a.clientId.localeCompare(b.clientId),
  );
}

function encodeYjsCompatibleSnapshot(
  documentId: string,
  roomId: string,
  stateVector: CrdtVectorClock,
  operations: readonly CrdtDeltaOperation[],
  explicitSnapshotBase64?: string,
): string {
  if (explicitSnapshotBase64 && explicitSnapshotBase64.length > 0) {
    return explicitSnapshotBase64;
  }
  const canonical = canonicalJson({
    format: "yjs-v1-compat",
    documentId,
    roomId,
    stateVector,
    operations,
  });
  return Buffer.from(canonical, "utf8").toString("base64");
}

export class CrdtMultiplayerPresenceService {
  private readonly adapter: CrdtPresencePersistenceAdapter;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CrdtServiceDeps = {}) {
    this.adapter = createCrdtPresenceAdapter(deps.repository);
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): CrdtRateLimitMeta {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for CRDT co-editing operations.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
    return {
      remaining: decision.remaining,
      retryAfterSeconds: decision.retryAfterSeconds,
    };
  }

  async listSnapshots(
    tenantId: string,
    limit = 25,
  ): Promise<{
    items: CoreStateRow<CrdtSnapshotPayload>[];
    rateLimit: CrdtRateLimitMeta;
  }> {
    const rateLimit = this.enforceRateLimit(tenantId);
    const items = await this.adapter.listByTenant(tenantId, limit);
    return { items, rateLimit };
  }

  async getSnapshot(
    tenantId: string,
    id: string,
  ): Promise<{
    item: CoreStateRow<CrdtSnapshotPayload>;
    rateLimit: CrdtRateLimitMeta;
  }> {
    const rateLimit = this.enforceRateLimit(tenantId);
    const item = await this.adapter.findById(tenantId, id);
    if (!item) {
      throw new DomainError(
        "NOT_FOUND",
        `CRDT snapshot '${id}' was not found.`,
        404,
      );
    }
    return { item, rateLimit };
  }

  async createSnapshot(
    ctx: CrdtCreateContext,
    input: CreateCrdtSnapshotInput,
  ): Promise<CrdtMutationResult> {
    const rateLimit = this.enforceRateLimit(ctx.tenantId);

    const existing = await this.adapter.findByIdempotencyKey(
      ctx.tenantId,
      ctx.idempotencyKey,
    );
    if (existing) {
      const replayEvent = buildCloudEvent({
        source: R04_F22_EVENT_SOURCE,
        type: R04_F22_EVENT_TYPE,
        subject: existing.id,
        tenantId: ctx.tenantId,
        auditChecksum: existing.audit_checksum,
        data: existing.payload_json,
      });
      return {
        row: existing,
        replayed: true,
        event: replayEvent,
        rateLimit,
      };
    }

    const startMs = performance.now();
    const nowIso = new Date().toISOString();
    const breakerOpen = this.circuitBreaker.isOpen(ctx.tenantId);
    const degradedFallback = Boolean(input.simulateDegraded) || breakerOpen;
    const degradedReason = input.simulateDegraded
      ? "SIMULATED_DEGRADED_FALLBACK"
      : breakerOpen
        ? "CIRCUIT_BREAKER_OPEN"
        : null;

    const mergedOps = mergeDeltaOperations([], input.operations);
    const mergedVector = mergeStateVectors(
      input.stateVector,
      input.incomingStateVector,
      mergedOps,
    );
    const lamportClock = computeLamportClock(mergedVector, mergedOps);
    const presenceRoster = mergePresenceRoster([], input.editors, [], nowIso);
    const snapshotBase64 = encodeYjsCompatibleSnapshot(
      input.documentId,
      input.roomId,
      mergedVector,
      mergedOps,
      input.snapshotBase64,
    );

    const deltaDigestSha256 = computeSha256Hex({
      documentId: input.documentId,
      roomId: input.roomId,
      stateVector: mergedVector,
      operations: mergedOps,
      snapshotBase64,
    });

    const propagationMs = Number((performance.now() - startMs).toFixed(3));
    const withinPropagationSla = propagationMs < PROPAGATION_SLA_MS;

    const payload: CrdtSnapshotPayload = {
      featureId: R04_F22_FEATURE_ID,
      documentId: input.documentId,
      roomId: input.roomId,
      stateVector: mergedVector,
      lamportClock,
      operations: mergedOps,
      appliedOperationCount: mergedOps.length,
      presenceRoster,
      activeEditorCount: presenceRoster.length,
      maxConcurrentEditors: MAX_CONCURRENT_EDITORS,
      snapshotBase64,
      deltaDigestSha256,
      propagationMs,
      withinPropagationSla,
      degradedFallback,
      degradedReason,
      mergedAt: nowIso,
    };

    const status: CoreExecutionStatus = degradedFallback
      ? "DEGRADED"
      : "COMPLETED";
    const snapshotId = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id: snapshotId,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      idempotencyKey: ctx.idempotencyKey,
      status,
      payload,
    });

    let row: CoreStateRow<CrdtSnapshotPayload>;
    try {
      row = await this.adapter.insertSnapshot({
        id: snapshotId,
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        idempotency_key: ctx.idempotencyKey,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });
      if (!degradedFallback) {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
      throw error;
    }

    const unitsConsumed = Math.max(
      1,
      mergedOps.length + presenceRoster.length,
    );
    await this.adapter.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: R04_F22_FEATURE_ID,
      resource_id: row.id,
      units_consumed: unitsConsumed,
      event_type: R04_F22_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent({
      source: R04_F22_EVENT_SOURCE,
      type: R04_F22_EVENT_TYPE,
      subject: row.id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: payload,
    });

    return {
      row,
      replayed: false,
      event,
      rateLimit,
    };
  }

  async updateSnapshot(
    ctx: CrdtActorContext,
    input: PatchCrdtSnapshotInput,
  ): Promise<CrdtMutationResult> {
    const rateLimit = this.enforceRateLimit(ctx.tenantId);

    const existing = await this.adapter.findById(ctx.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `CRDT snapshot '${input.id}' was not found.`,
        404,
      );
    }

    const startMs = performance.now();
    const nowIso = new Date().toISOString();
    const breakerOpen = this.circuitBreaker.isOpen(ctx.tenantId);
    const degradedFallback = Boolean(input.simulateDegraded) || breakerOpen;
    const degradedReason = input.simulateDegraded
      ? "SIMULATED_DEGRADED_FALLBACK"
      : breakerOpen
        ? "CIRCUIT_BREAKER_OPEN"
        : null;

    const prev = existing.payload_json;
    const mergedOps = mergeDeltaOperations(
      prev.operations,
      input.operations ?? [],
    );
    const mergedVector = mergeStateVectors(
      prev.stateVector,
      input.incomingStateVector,
      mergedOps,
    );
    const lamportClock = computeLamportClock(mergedVector, mergedOps);
    const presenceRoster = mergePresenceRoster(
      prev.presenceRoster,
      input.editors ?? [],
      input.removeClientIds ?? [],
      nowIso,
    );
    const snapshotBase64 = encodeYjsCompatibleSnapshot(
      prev.documentId,
      prev.roomId,
      mergedVector,
      mergedOps,
      input.snapshotBase64,
    );

    const deltaDigestSha256 = computeSha256Hex({
      documentId: prev.documentId,
      roomId: prev.roomId,
      stateVector: mergedVector,
      operations: mergedOps,
      snapshotBase64,
    });

    const propagationMs = Number((performance.now() - startMs).toFixed(3));
    const withinPropagationSla = propagationMs < PROPAGATION_SLA_MS;

    const payload: CrdtSnapshotPayload = {
      featureId: R04_F22_FEATURE_ID,
      documentId: prev.documentId,
      roomId: prev.roomId,
      stateVector: mergedVector,
      lamportClock,
      operations: mergedOps,
      appliedOperationCount: mergedOps.length,
      presenceRoster,
      activeEditorCount: presenceRoster.length,
      maxConcurrentEditors: MAX_CONCURRENT_EDITORS,
      snapshotBase64,
      deltaDigestSha256,
      propagationMs,
      withinPropagationSla,
      degradedFallback,
      degradedReason,
      mergedAt: nowIso,
    };

    const status: CoreExecutionStatus = degradedFallback
      ? "DEGRADED"
      : "COMPLETED";
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      expectedVersion: input.expectedVersion,
      status,
      payload,
    });

    let updated: CoreStateRow<CrdtSnapshotPayload> | null;
    try {
      updated = await this.adapter.updateSnapshotWithOptimisticLock({
        tenantId: ctx.tenantId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });
      if (!degradedFallback) {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
      throw error;
    }

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict for CRDT snapshot '${input.id}' at version ${input.expectedVersion}.`,
        409,
        {
          id: input.id,
          expectedVersion: input.expectedVersion,
        },
      );
    }

    const unitsConsumed = Math.max(
      1,
      (input.operations?.length ?? 0) + (input.editors?.length ?? 0),
    );
    await this.adapter.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: R04_F22_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: unitsConsumed,
      event_type: R04_F22_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent({
      source: R04_F22_EVENT_SOURCE,
      type: R04_F22_EVENT_TYPE,
      subject: updated.id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: payload,
    });

    return {
      row: updated,
      replayed: false,
      event,
      rateLimit,
    };
  }

  async deleteSnapshot(
    ctx: CrdtActorContext,
    id: string,
  ): Promise<CrdtDeleteResult> {
    const rateLimit = this.enforceRateLimit(ctx.tenantId);
    const deleted = await this.adapter.deleteSnapshot(ctx.tenantId, id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `CRDT snapshot '${id}' was not found.`,
        404,
      );
    }

    const deletedAt = new Date().toISOString();
    const deleteData = {
      featureId: R04_F22_FEATURE_ID,
      snapshotId: id,
      deletedAt,
    };
    const auditChecksum = computeSha256Hex({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      ...deleteData,
    });

    await this.adapter.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: R04_F22_FEATURE_ID,
      resource_id: id,
      units_consumed: 1,
      event_type: R04_F22_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent({
      source: R04_F22_EVENT_SOURCE,
      type: R04_F22_EVENT_TYPE,
      subject: id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: deleteData,
    });

    return {
      deleted: true,
      id,
      event,
      rateLimit,
    };
  }
}
