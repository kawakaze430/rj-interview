import type { AtomicUsageStateRepository } from "../shared/supabase_state_repository";
import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
import type {
  CloudEventEnvelope,
  CoreStateRepository,
  CoreStateRow,
} from "../shared/production_kernel";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../shared/production_kernel";
import {
  buildInitialWhiteboardState,
  reconcileWhiteboardDeltas,
  reconcileWhiteboardFallback,
} from "./coding_whiteboard_system_design_sim_adapter";
import type {
  WhiteboardDeltaResult,
  WhiteboardStatePayload,
} from "./coding_whiteboard_system_design_sim_schema";
import {
  ApplyWhiteboardDeltaSchema,
  CreateWhiteboardSessionSchema,
  DeleteWhiteboardSessionSchema,
} from "./coding_whiteboard_system_design_sim_schema";

export const CODING_WHITEBOARD_FEATURE_ID = "R04-F03";
export const CODING_WHITEBOARD_EVENT_TYPE =
  "com.vitatalent.r04.coding_whiteboard_system_design_sim.v1";
export const CODING_WHITEBOARD_EVENT_SOURCE =
  "/api/v2/rj_interview/coding-whiteboard-system-design-sim";

export interface CodingWhiteboardServiceDeps {
  repository: CoreStateRepository<WhiteboardStatePayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface CodingWhiteboardCreateResult {
  row: CoreStateRow<WhiteboardStatePayload>;
  idempotentReplay: boolean;
  degraded: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface CodingWhiteboardDeltaServiceResult {
  row: CoreStateRow<WhiteboardStatePayload>;
  deltaResult: WhiteboardDeltaResult;
  degraded: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface CodingWhiteboardDeleteResult {
  deleted: true;
  id: string;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export class CodingWhiteboardSimService {
  private readonly repository: CoreStateRepository<WhiteboardStatePayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CodingWhiteboardServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for coding whiteboard simulator.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  async createSession(
    principal: AuthenticatedPrincipal,
    input: unknown,
    idempotencyKey: string,
  ): Promise<CodingWhiteboardCreateResult> {
    this.enforceRateLimit(principal.tenantId);

    const normalizedKey = idempotencyKey.trim();
    if (!normalizedKey) {
      throw new DomainError(
        "MISSING_IDEMPOTENCY_KEY",
        "A non-empty idempotency key is required.",
        400,
      );
    }

    const parsed = CreateWhiteboardSessionSchema.safeParse(input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid coding whiteboard session payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const repository = this.repository as CoreStateRepository<WhiteboardStatePayload> & Partial<AtomicUsageStateRepository<WhiteboardStatePayload>>;
    const existing = repository.insertWithUsage ? null : await repository.findByIdempotencyKey(
      principal.tenantId,
      normalizedKey,
    );
    if (existing) {
      if (existing.actor_id !== principal.actorId) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "Request key already used.", 409);
      }
      const replayEvent = buildCloudEvent({
        source: CODING_WHITEBOARD_EVENT_SOURCE,
        type: CODING_WHITEBOARD_EVENT_TYPE,
        subject: existing.id,
        tenantId: principal.tenantId,
        auditChecksum: existing.audit_checksum,
        data: {
          action: "session_created_replay",
          featureId: CODING_WHITEBOARD_FEATURE_ID,
          sessionId: existing.id,
          version: existing.version,
          snapshotChecksum: existing.payload_json.snapshotChecksum,
        },
      });
      return {
        row: existing,
        idempotentReplay: true,
        degraded: existing.status === "DEGRADED",
        event: replayEvent,
      };
    }

    const degraded =
      parsed.data.simulateDegraded === true ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const initialState = buildInitialWhiteboardState({
      ...parsed.data,
      simulateDegraded: degraded,
    });

    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      idempotencyKey: normalizedKey,
      snapshotChecksum: initialState.snapshotChecksum,
    });

    const state: Parameters<CoreStateRepository<WhiteboardStatePayload>["insert"]>[0] = {
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: normalizedKey,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: initialState,
      audit_checksum: auditChecksum,
    };
    const commit = repository.insertWithUsage
      ? await repository.insertWithUsage(state, {
          units: 1, eventType: CODING_WHITEBOARD_EVENT_TYPE,
          requestFingerprint: computeSha256Hex({ actor: principal.actorId, input: parsed.data }),
        })
      : null;
    const row = commit ? commit.row : await repository.insert(state);
    if (!commit) {
      await this.repository.recordUsage({
        tenant_id: principal.tenantId,
        actor_id: principal.actorId,
        feature_id: CODING_WHITEBOARD_FEATURE_ID,
        resource_id: row.id,
        units_consumed: 1,
        event_type: CODING_WHITEBOARD_EVENT_TYPE,
        audit_checksum: auditChecksum,
      });
    }
    if (commit?.replayed) {
      return {
        row, idempotentReplay: true, degraded: row.status === "DEGRADED",
        event: buildCloudEvent({
          source: CODING_WHITEBOARD_EVENT_SOURCE, type: CODING_WHITEBOARD_EVENT_TYPE,
          tenantId: principal.tenantId, subject: row.id, auditChecksum: row.audit_checksum,
          data: { action: "session_created_replay", featureId: CODING_WHITEBOARD_FEATURE_ID,
            sessionId: row.id, version: row.version, snapshotChecksum: row.payload_json.snapshotChecksum },
        }),
      };
    }

    const event = buildCloudEvent({
      source: CODING_WHITEBOARD_EVENT_SOURCE,
      type: CODING_WHITEBOARD_EVENT_TYPE,
      subject: row.id,
      tenantId: principal.tenantId,
      auditChecksum,
      data: {
        action: "session_created",
        featureId: CODING_WHITEBOARD_FEATURE_ID,
        sessionId: row.id,
        language: initialState.language,
        nodeCount: initialState.nodes.length,
        edgeCount: initialState.edges.length,
        version: row.version,
        degraded,
        snapshotChecksum: initialState.snapshotChecksum,
      },
    });

    return {
      row,
      idempotentReplay: false,
      degraded,
      event,
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
    filters?: Parameters<CoreStateRepository<never>["listByTenant"]>[2],
  ): Promise<CoreStateRow<WhiteboardStatePayload>[]> {
    this.enforceRateLimit(principal.tenantId);
    const boundedLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
    return this.repository.listByTenant(principal.tenantId, boundedLimit, filters);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<WhiteboardStatePayload>> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = DeleteWhiteboardSessionSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Whiteboard session id must be a valid UUID.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const row = await this.repository.findById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        "Coding whiteboard session not found.",
        404,
      );
    }
    return row;
  }

  async applyDelta(
    principal: AuthenticatedPrincipal,
    input: unknown,
  ): Promise<CodingWhiteboardDeltaServiceResult> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = ApplyWhiteboardDeltaSchema.safeParse(input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid whiteboard delta payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const delta = parsed.data;
    const existing = await this.repository.findById(
      principal.tenantId,
      delta.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Coding whiteboard session not found.",
        404,
      );
    }

    if (existing.version !== delta.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${delta.expectedVersion}, found ${existing.version}.`,
        409,
        {
          expectedVersion: delta.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    let degraded =
      delta.simulateDegraded === true ||
      this.circuitBreaker.isOpen(principal.tenantId);
    let deltaResult: WhiteboardDeltaResult;

    if (degraded) {
      deltaResult = reconcileWhiteboardFallback(existing.payload_json, delta);
    } else {
      try {
        deltaResult = reconcileWhiteboardDeltas(existing.payload_json, delta);
        this.circuitBreaker.recordSuccess(principal.tenantId);
      } catch (error) {
        if (error instanceof DomainError && error.status < 500) throw error;
        this.circuitBreaker.recordFailure(principal.tenantId);
        degraded = true;
        deltaResult = reconcileWhiteboardFallback(existing.payload_json, delta);
      }
    }

    const nextVersion = delta.expectedVersion + 1;
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      version: nextVersion,
      lamportClock: deltaResult.nextState.lamportClock,
      snapshotChecksum: deltaResult.snapshotChecksum,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: existing.id,
      expectedVersion: delta.expectedVersion,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: deltaResult.nextState,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        "Concurrent update conflict detected while applying whiteboard delta.",
        409,
        {
          expectedVersion: delta.expectedVersion,
        },
      );
    }

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: CODING_WHITEBOARD_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: Math.max(1, deltaResult.appliedOperations),
      event_type: CODING_WHITEBOARD_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent({
      source: CODING_WHITEBOARD_EVENT_SOURCE,
      type: CODING_WHITEBOARD_EVENT_TYPE,
      subject: updated.id,
      tenantId: principal.tenantId,
      auditChecksum,
      data: {
        action: "delta_applied",
        featureId: CODING_WHITEBOARD_FEATURE_ID,
        sessionId: updated.id,
        version: updated.version,
        lamportClock: deltaResult.nextState.lamportClock,
        appliedOperations: deltaResult.appliedOperations,
        skippedOperations: deltaResult.skippedOperations,
        prunedTombstones: deltaResult.prunedTombstones,
        compacted: deltaResult.compacted,
        causalOrder: deltaResult.causalOrder,
        degraded,
        snapshotChecksum: deltaResult.snapshotChecksum,
      },
    });

    return {
      row: updated,
      deltaResult,
      degraded,
      event,
    };
  }

  async remove(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CodingWhiteboardDeleteResult> {
    this.enforceRateLimit(principal.tenantId);

    const parsed = DeleteWhiteboardSessionSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Whiteboard session id must be a valid UUID.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const deleted = await this.repository.deleteById(
      principal.tenantId,
      parsed.data.id,
    );
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        "Coding whiteboard session not found.",
        404,
      );
    }

    const auditChecksum = computeSha256Hex({
      id: parsed.data.id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      action: "session_deleted",
    });

    await this.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: CODING_WHITEBOARD_FEATURE_ID,
      resource_id: parsed.data.id,
      units_consumed: 1,
      event_type: CODING_WHITEBOARD_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent({
      source: CODING_WHITEBOARD_EVENT_SOURCE,
      type: CODING_WHITEBOARD_EVENT_TYPE,
      subject: parsed.data.id,
      tenantId: principal.tenantId,
      auditChecksum,
      data: {
        action: "session_deleted",
        featureId: CODING_WHITEBOARD_FEATURE_ID,
        sessionId: parsed.data.id,
      },
    });

    return {
      deleted: true,
      id: parsed.data.id,
      event,
    };
  }
}
