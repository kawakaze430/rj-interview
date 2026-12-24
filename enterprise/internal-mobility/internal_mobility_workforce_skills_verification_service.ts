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
  applyManagerVisibilityRedaction,
  buildInternalMobilityPayload,
  computeSkillBadgeSignature,
  createInternalMobilitySupabaseRepository,
} from "./internal_mobility_workforce_skills_verification_adapter";
import {
  CreateInternalMobilitySchema,
  DeleteInternalMobilitySchema,
  INTERNAL_MOBILITY_EVENT_SOURCE,
  INTERNAL_MOBILITY_EVENT_TYPE,
  INTERNAL_MOBILITY_FEATURE_ID,
  UpdateInternalMobilitySchema,
  type InternalMobilityPayload,
  type InternalMobilityRow,
  type ViewerRole,
} from "./internal_mobility_workforce_skills_verification_schema";

export interface InternalMobilityContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface InternalMobilityServiceDeps {
  repository?: CoreStateRepository<InternalMobilityPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface InternalMobilityListFilters {
  limit?: number;
  status?: string;
  q?: string;
  viewerRole?: ViewerRole;
}

export class InternalMobilityWorkforceSkillsService {
  readonly feature_id = INTERNAL_MOBILITY_FEATURE_ID;
  readonly event_type = INTERNAL_MOBILITY_EVENT_TYPE;

  private readonly repository: CoreStateRepository<InternalMobilityPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: InternalMobilityServiceDeps = {}) {
    this.repository = deps.repository ?? createInternalMobilitySupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for internal mobility skills verification.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: InternalMobilityRow,
    action: "VERIFIED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: INTERNAL_MOBILITY_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        employeeId: row.payload_json.employeeId,
        assessmentDomain: row.payload_json.assessmentDomain,
        certifiedSkillCount: row.payload_json.certifiedSkills.length,
        badgeIssued: row.payload_json.badgeIssued,
        managerOptInSharing: row.payload_json.managerOptInSharing,
        version: row.version,
      },
    });
  }

  async verify(
    ctx: InternalMobilityContext,
    rawInput: unknown,
  ): Promise<{
    data: InternalMobilityRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreateInternalMobilitySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid internal mobility skills verification payload.",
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
            employeeId: parsed.data.employeeId,
            department: parsed.data.department,
            assessmentDomain: parsed.data.assessmentDomain,
            skillAssessments: parsed.data.skillAssessments,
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
    const payload = buildInternalMobilityPayload(parsed.data, ctx.tenantId, degraded);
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

    return { data: row, event: this.makeEvent(row, "VERIFIED"), replayed: false };
  }

  async list(
    tenantId: string,
    filters: InternalMobilityListFilters = {},
  ): Promise<InternalMobilityRow[]> {
    const requestedLimit = filters.limit ?? 50;
    const boundedLimit = Math.min(Math.max(1, requestedLimit), 100);
    const normalizedStatus = filters.status?.trim().toUpperCase();
    const normalizedQuery = filters.q?.trim().toLowerCase();

    const fetchLimit = normalizedStatus || normalizedQuery ? 100 : boundedLimit;
    const rows = await this.repository.listByTenant(tenantId, fetchLimit);

    const filtered = rows.filter((row) => {
      if (normalizedStatus && row.status.toUpperCase() !== normalizedStatus) {
        return false;
      }
      if (normalizedQuery) {
        const haystack = [
          row.id,
          row.payload_json.employeeId,
          row.payload_json.department,
          row.payload_json.assessmentDomain,
          row.payload_json.reviewerNotes ?? "",
          ...row.payload_json.certifiedSkills,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }
      return true;
    });

    return filtered
      .slice(0, boundedLimit)
      .map((row) => applyManagerVisibilityRedaction(row, filters.viewerRole));
  }

  async getById(
    tenantId: string,
    id: string,
    viewerRole?: ViewerRole,
  ): Promise<InternalMobilityRow> {
    const parsed = DeleteInternalMobilitySchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid internal mobility verification record ID.",
        400,
      );
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Internal mobility verification record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return applyManagerVisibilityRedaction(row, viewerRole);
  }

  async update(
    ctx: InternalMobilityContext,
    rawInput: unknown,
  ): Promise<{
    data: InternalMobilityRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdateInternalMobilitySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid internal mobility update payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Internal mobility verification record '${parsed.data.id}' not found.`,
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
    const nextBadgeIssued = existing.payload_json.certifiedSkills.length > 0 && !nextDegraded;
    const nextSignedSkillBadgeHex = computeSkillBadgeSignature({
      tenantId: ctx.tenantId,
      employeeId: existing.payload_json.employeeId,
      assessmentDomain: existing.payload_json.assessmentDomain,
      certifiedSkills: existing.payload_json.certifiedSkills,
      overallReadinessPct: existing.payload_json.overallReadinessPct,
      badgeIssued: nextBadgeIssued,
    });

    const updatedPayload: InternalMobilityPayload = {
      ...existing.payload_json,
      mobilityMode: nextDegraded
        ? "OFFLINE_SKILL_SNAPSHOT_FALLBACK"
        : "LIVE_SKILLS_VERIFICATION",
      badgeIssued: nextBadgeIssued,
      signedSkillBadgeHex: nextSignedSkillBadgeHex,
      managerOptInSharing:
        parsed.data.managerOptInSharing !== undefined
          ? parsed.data.managerOptInSharing
          : existing.payload_json.managerOptInSharing,
      managerVisibilityRedacted: false,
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
    const parsed = DeleteInternalMobilitySchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid internal mobility verification record ID.",
        400,
      );
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Internal mobility verification record '${parsed.data.id}' not found.`,
        404,
      );
    }
    return { deleted: true, id: parsed.data.id };
  }
}
