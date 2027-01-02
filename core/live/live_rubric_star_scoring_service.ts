import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../shared/production_kernel";
import {
  computeRubricInputFingerprint,
  type LiveRubricRepository,
  evaluateRubricDeterministic,
  evaluateRubricFallback,
} from "./live_rubric_star_scoring_adapter";
import type {
  CreateRubricEvaluationInput,
  RubricEvaluationEventData,
  RubricEvaluationPayload,
  RubricEvaluationResult,
  UpdateRubricEvaluationInput,
} from "./live_rubric_star_scoring_schema";

export const LIVE_RUBRIC_FEATURE_ID = "R04-F02" as const;
export const LIVE_RUBRIC_EVENT_TYPE =
  "com.vitatalent.r04.live_rubric_star_scoring.v1" as const;
export const DEFAULT_LIVE_RUBRIC_EVENT_SOURCE =
  "/rj-interview/v2/live-rubric-star-scoring" as const;

const IDEMPOTENCY_CONFLICT_MESSAGE =
  "This idempotency key belongs to a different or unverifiable create request.";

export interface RubricScoringProgress {
  overallScore: number;
  degradedMode: boolean;
  replayed: boolean;
}

export interface LiveRubricStarScoringServiceDeps {
  repository: LiveRubricRepository;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  eventSource?: string;
}

export function verifyRubricRow(row: CoreStateRow<RubricEvaluationPayload>) {
  const { id, tenant_id, actor_id, idempotency_key, status, version, payload_json: payload } = row;
  const expected = computeSha256Hex({ id, tenant_id, actor_id, idempotency_key, status, version, payload });
  if (row.audit_checksum !== expected) {
    throw new DomainError("INVALID_RUBRIC_CHECKSUM", "Stored rubric revision failed verification.", 409);
  }
  return row;
}

export class LiveRubricStarScoringService {
  private readonly repository: LiveRubricRepository;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;
  private readonly eventSource: string;

  constructor(deps: LiveRubricStarScoringServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
    this.eventSource = deps.eventSource ?? DEFAULT_LIVE_RUBRIC_EVENT_SOURCE;
  }

  private buildEvaluationCloudEvent(
    row: CoreStateRow<RubricEvaluationPayload>,
    replayed: boolean,
  ): CloudEventEnvelope<RubricEvaluationEventData> {
    const payload = row.payload_json;
    return buildCloudEvent<RubricEvaluationEventData>({
      source: this.eventSource,
      type: LIVE_RUBRIC_EVENT_TYPE,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        evaluationId: row.id,
        sessionId: payload.sessionId,
        roleLevel: payload.roleLevel,
        overallScore: payload.overallScore,
        starCompositeScore: payload.starCompositeScore,
        weightedRubricScore: payload.weightedRubricScore,
        recommendationBand: payload.recommendationBand,
        degradedMode: row.status === "DEGRADED" || payload.degradedMode,
        replayed,
        version: row.version,
      },
    });
  }

  async execute(
    principal: AuthenticatedPrincipal,
    input: CreateRubricEvaluationInput,
    idempotencyKey?: string,
    onScored?: (progress: RubricScoringProgress) => void,
  ): Promise<RubricEvaluationResult> {
    const rateCheck = this.rateLimiter.consume(principal.tenantId, 1);
    if (!rateCheck.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Per-tenant rate limit exceeded for live rubric scoring.",
        429,
        {
          remaining: rateCheck.remaining,
          retryAfterSeconds: rateCheck.retryAfterSeconds,
        },
      );
    }

    const inputFingerprint = computeRubricInputFingerprint(input);
    const reviewerNotes = input.reviewerNotes ?? null;
    const simulateDegraded = input.simulateDegraded === true;
    const createRequestFingerprint = computeSha256Hex({
      inputFingerprint,
      roleLevel: input.roleLevel,
      reviewerNotes,
      simulateDegraded,
    });
    const resolvedIdempotencyKey =
      idempotencyKey?.trim() ||
      input.idempotencyKey?.trim() ||
      (reviewerNotes === null && !simulateDegraded
        ? inputFingerprint
        : createRequestFingerprint);

    const existing = await this.repository.findByIdempotencyKey(
      principal.tenantId,
      resolvedIdempotencyKey,
    );
    if (existing) {
      verifyRubricRow(existing);
      const original = existing.payload_json.createRequestFingerprint;
      // Legacy records lack a create snapshot. Only replay when the original
      // ordinary request is still known; an edited row cannot reconstruct it.
      const matches = original
        ? original === createRequestFingerprint
        : existing.version === 1 &&
          !simulateDegraded &&
          !existing.payload_json.degradedMode &&
          existing.payload_json.inputFingerprint === inputFingerprint &&
          existing.payload_json.reviewerNotes === reviewerNotes;
      if (!matches || existing.actor_id !== principal.actorId) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", IDEMPOTENCY_CONFLICT_MESSAGE, 409);
      }
      const degradedMode =
        existing.status === "DEGRADED" || existing.payload_json.degradedMode;
      onScored?.({
        overallScore: existing.payload_json.overallScore,
        degradedMode,
        replayed: true,
      });
      return {
        row: existing,
        replayed: true,
        degradedMode,
        cloudEvent: this.buildEvaluationCloudEvent(existing, true),
      };
    }

    const shouldUseFallback =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);

    let payload: RubricEvaluationPayload;
    if (shouldUseFallback) {
      payload = evaluateRubricFallback(input);
    } else {
      try {
        payload = evaluateRubricDeterministic(input);
        this.circuitBreaker.recordSuccess(principal.tenantId);
      } catch {
        this.circuitBreaker.recordFailure(principal.tenantId);
        payload = evaluateRubricFallback(input);
      }
    }

    payload = { ...payload, createRequestFingerprint };
    const status: CoreExecutionStatus = payload.degradedMode
      ? "DEGRADED"
      : "COMPLETED";
    onScored?.({
      overallScore: payload.overallScore,
      degradedMode: payload.degradedMode,
      replayed: false,
    });
    const resourceId = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id: resourceId,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: resolvedIdempotencyKey,
      status,
      version: 1,
      payload,
    });

    const state: Parameters<CoreStateRepository<RubricEvaluationPayload>["insert"]>[0] = {
      id: resourceId,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: resolvedIdempotencyKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    };
    let persisted: Awaited<ReturnType<NonNullable<LiveRubricRepository["commitEvaluation"]>>>;
    if (this.repository.commitEvaluation) {
      persisted = await this.repository.commitEvaluation(state, {
        eventType: LIVE_RUBRIC_EVENT_TYPE,
        requestFingerprint: computeSha256Hex({
          actorId: principal.actorId,
          createRequestFingerprint,
        }),
      });
    } else {
      // In-memory and custom repositories retain the existing test/injection contract.
      const row = await this.repository.insert(state);
      await this.repository.recordUsage({
        tenant_id: principal.tenantId,
        actor_id: principal.actorId,
        feature_id: LIVE_RUBRIC_FEATURE_ID,
        resource_id: row.id,
        units_consumed: 1,
        event_type: LIVE_RUBRIC_EVENT_TYPE,
        audit_checksum: row.audit_checksum,
      });
      persisted = { row, replayed: false };
    }

    const { row, replayed } = persisted;
    verifyRubricRow(row);
    return {
      row,
      replayed,
      degradedMode: row.status === "DEGRADED" || row.payload_json.degradedMode,
      cloudEvent: this.buildEvaluationCloudEvent(row, replayed),
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
    filters?: Parameters<CoreStateRepository<never>["listByTenant"]>[2],
  ): Promise<CoreStateRow<RubricEvaluationPayload>[]> {
    return (await this.repository.listByTenant(principal.tenantId, limit, filters)).map(verifyRubricRow);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<RubricEvaluationPayload>> {
    const row = await this.repository.findById(principal.tenantId, id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        "Rubric evaluation not found.",
        404,
        { id },
      );
    }
    return verifyRubricRow(row);
  }

  async update(
    principal: AuthenticatedPrincipal,
    input: UpdateRubricEvaluationInput,
  ): Promise<CoreStateRow<RubricEvaluationPayload>> {
    const existing = await this.repository.findById(
      principal.tenantId,
      input.id,
    );
    if (!existing) {
      throw new DomainError(
        "CONFLICT",
        "Rubric evaluation not found or version mismatch.",
        409,
        {
          id: input.id,
          expectedVersion: input.expectedVersion,
        },
      );
    }

    verifyRubricRow(existing);
    if (existing.version !== input.expectedVersion) {
      throw new DomainError(
        "CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
        409,
        {
          id: input.id,
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const mergedInput: CreateRubricEvaluationInput = {
      sessionId: existing.payload_json.sessionId,
      roleLevel: existing.payload_json.roleLevel,
      candidateResponse:
        input.candidateResponse ?? existing.payload_json.candidateResponse,
      rubricCriteria:
        input.rubricCriteria ?? existing.payload_json.rubricCriteria,
      reviewerNotes:
        input.reviewerNotes !== undefined
          ? input.reviewerNotes
          : (existing.payload_json.reviewerNotes ?? undefined),
      simulateDegraded: this.circuitBreaker.isOpen(principal.tenantId),
    };

    const scored = mergedInput.simulateDegraded
      ? evaluateRubricFallback(mergedInput)
      : evaluateRubricDeterministic(mergedInput);
    const original = existing.payload_json.createRequestFingerprint;
    const recomputedPayload = original
      ? { ...scored, createRequestFingerprint: original }
      : scored;

    const status: CoreExecutionStatus = recomputedPayload.degradedMode
      ? "DEGRADED"
      : "COMPLETED";
    const nextVersion = input.expectedVersion + 1;
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenant_id: principal.tenantId,
      actor_id: existing.actor_id,
      idempotency_key: existing.idempotency_key,
      status,
      version: nextVersion,
      payload: recomputedPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status,
      payload_json: recomputedPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "CONFLICT",
        "Optimistic lock conflict while updating rubric evaluation.",
        409,
        {
          id: input.id,
          expectedVersion: input.expectedVersion,
        },
      );
    }

    return verifyRubricRow(updated);
  }

  async remove(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<{ deleted: true; id: string }> {
    const deleted = await this.repository.deleteById(principal.tenantId, id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        "Rubric evaluation not found.",
        404,
        { id },
      );
    }
    return { deleted: true, id };
  }
}
