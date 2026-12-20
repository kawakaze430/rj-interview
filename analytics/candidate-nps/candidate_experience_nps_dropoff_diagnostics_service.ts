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
  buildCandidateNpsDiagnosticsPayload,
  createCandidateNpsDiagnosticsSupabaseRepository,
} from "./candidate_experience_nps_dropoff_diagnostics_adapter";
import {
  CANDIDATE_NPS_EVENT_SOURCE,
  CANDIDATE_NPS_EVENT_TYPE,
  CANDIDATE_NPS_FEATURE_ID,
  CreateCandidateNpsDiagnosticsSchema,
  DeleteCandidateNpsDiagnosticsSchema,
  UpdateCandidateNpsDiagnosticsSchema,
  type CandidateNpsDiagnosticsPayload,
  type CandidateNpsDiagnosticsRow,
} from "./candidate_experience_nps_dropoff_diagnostics_schema";

export interface CandidateNpsDiagnosticsContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface CandidateNpsDiagnosticsListOptions {
  limit?: number;
  status?: string;
  q?: string;
}

export interface CandidateNpsDiagnosticsServiceDeps {
  repository?: CoreStateRepository<CandidateNpsDiagnosticsPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class CandidateExperienceNpsDiagnosticsService {
  readonly feature_id = CANDIDATE_NPS_FEATURE_ID;
  readonly event_type = CANDIDATE_NPS_EVENT_TYPE;

  private readonly repository: CoreStateRepository<CandidateNpsDiagnosticsPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: CandidateNpsDiagnosticsServiceDeps = {}) {
    this.repository = deps.repository ?? createCandidateNpsDiagnosticsSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for candidate NPS drop-off diagnostics.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: CandidateNpsDiagnosticsRow,
    action: "ANALYZED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: CANDIDATE_NPS_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        cohortLabel: row.payload_json.cohortLabel,
        diagnosticsMode: row.payload_json.diagnosticsMode,
        totalResponses: row.payload_json.totalResponses,
        npsScore: row.payload_json.npsScore,
        completionRatePct: row.payload_json.completionRatePct,
        dropOffRatePct: row.payload_json.dropOffRatePct,
        micFailureRatePct: row.payload_json.micFailureRatePct,
        latencySpikeDropOffRatePct: row.payload_json.latencySpikeDropOffRatePct,
        version: row.version,
      },
    });
  }

  async analyze(ctx: CandidateNpsDiagnosticsContext, rawInput: unknown): Promise<{
    data: CandidateNpsDiagnosticsRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateCandidateNpsDiagnosticsSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid candidate NPS drop-off diagnostics payload.",
        400,
        { issues: parsed.error.issues },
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
    const payload = buildCandidateNpsDiagnosticsPayload(parsed.data, ctx.tenantId, degraded);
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
      units_consumed: Math.max(1, parsed.data.surveyResponses.length),
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "ANALYZED"), replayed: false };
  }

  async list(
    tenantId: string,
    options: CandidateNpsDiagnosticsListOptions = {},
  ): Promise<CandidateNpsDiagnosticsRow[]> {
    const rawLimit = options.limit ?? 50;
    const clampedLimit = Math.min(Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 50), 100);
    const statusFilter = options.status?.trim().toUpperCase();
    const queryFilter = options.q?.trim().toLowerCase();

    const fetchLimit = statusFilter || queryFilter ? 100 : clampedLimit;
    const rows = await this.repository.listByTenant(tenantId, fetchLimit);

    return rows
      .filter((row) => {
        if (statusFilter && row.status.toUpperCase() !== statusFilter) {
          return false;
        }
        if (queryFilter) {
          const cohortMatch = row.payload_json.cohortLabel.toLowerCase().includes(queryFilter);
          const modeMatch = row.payload_json.diagnosticsMode.toLowerCase().includes(queryFilter);
          const notesMatch = (row.payload_json.reviewerNotes ?? "")
            .toLowerCase()
            .includes(queryFilter);
          const idMatch = row.id.toLowerCase().includes(queryFilter);
          return cohortMatch || modeMatch || notesMatch || idMatch;
        }
        return true;
      })
      .slice(0, clampedLimit);
  }

  async getById(tenantId: string, id: string): Promise<CandidateNpsDiagnosticsRow> {
    const parsed = DeleteCandidateNpsDiagnosticsSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid candidate NPS drop-off diagnostics record ID.",
        400,
      );
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Candidate NPS drop-off diagnostics record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return row;
  }

  async update(ctx: CandidateNpsDiagnosticsContext, rawInput: unknown): Promise<{
    data: CandidateNpsDiagnosticsRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateCandidateNpsDiagnosticsSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid candidate NPS drop-off diagnostics update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Candidate NPS drop-off diagnostics record '${parsed.data.id}' not found.`,
        404,
      );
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

    const updatedPayload: CandidateNpsDiagnosticsPayload = {
      ...existing.payload_json,
      diagnosticsMode: nextDegraded ? "SURVEY_ONLY_FALLBACK" : "FULL_NPS_TELEMETRY_ENGINE",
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
    const parsed = DeleteCandidateNpsDiagnosticsSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid candidate NPS drop-off diagnostics record ID.",
        400,
      );
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Candidate NPS drop-off diagnostics record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
