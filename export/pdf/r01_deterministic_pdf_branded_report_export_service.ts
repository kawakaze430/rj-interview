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
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  normalizeBrandingConfig,
  renderDeterministicBrandedReport,
} from "./r01_deterministic_pdf_branded_report_export_adapter";
import {
  PDF_EXPORT_EVENT_TYPE,
  PDF_EXPORT_FEATURE_ID,
  PDF_EXPORT_SOURCE,
  type CreatePdfExportJobInput,
  type PdfExportJobPayload,
  type PdfRenderMode,
  type UpdatePdfExportJobInput,
} from "./r01_deterministic_pdf_branded_report_export_schema";

export interface PdfExportEventData {
  featureId: typeof PDF_EXPORT_FEATURE_ID;
  jobId: string;
  action: "created" | "replayed" | "updated" | "deleted";
  status: CoreExecutionStatus | "DELETED";
  renderMode?: PdfRenderMode;
  manifestSha256?: string;
  renderLatencyMs?: number;
  withinRenderSla?: boolean;
  version?: number;
}

export interface PdfExportActorContext {
  tenantId: string;
  actorId: string;
}

export interface PdfExportServiceDeps {
  repository: CoreStateRepository<PdfExportJobPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class PdfExportService {
  private readonly repository: CoreStateRepository<PdfExportJobPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: PdfExportServiceDeps) {
    this.repository = deps.repository;
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string, cost = 1): void {
    const decision = this.rateLimiter.consume(tenantId, cost);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        `Tenant rate limit exceeded. Retry after ${decision.retryAfterSeconds}s.`,
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  private resolveRenderStrategy(
    tenantId: string,
    simulateDegraded: boolean,
  ): {
    renderMode: PdfRenderMode;
    status: CoreExecutionStatus;
    degradedReason: string | null;
  } {
    const breakerOpen = this.circuitBreaker.isOpen(tenantId);
    if (breakerOpen) {
      return {
        renderMode: "html_fallback",
        status: "DEGRADED",
        degradedReason: "circuit_breaker_open",
      };
    }
    if (simulateDegraded) {
      this.circuitBreaker.recordFailure(tenantId);
      return {
        renderMode: "html_fallback",
        status: "DEGRADED",
        degradedReason: "simulated_degraded_mode",
      };
    }
    this.circuitBreaker.recordSuccess(tenantId);
    return {
      renderMode: "pdf_a_deterministic",
      status: "COMPLETED",
      degradedReason: null,
    };
  }

  async listJobs(
    tenantId: string,
    limit = 50,
  ): Promise<{
    jobs: CoreStateRow<PdfExportJobPayload>[];
    totalConsumedUnits: number;
  }> {
    this.enforceRateLimit(tenantId, 1);
    const [jobs, totalConsumedUnits] = await Promise.all([
      this.repository.listByTenant(tenantId, limit),
      this.repository.getTotalConsumedUnits(tenantId, PDF_EXPORT_FEATURE_ID),
    ]);
    return { jobs, totalConsumedUnits };
  }

  async getJobById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<PdfExportJobPayload>> {
    this.enforceRateLimit(tenantId, 1);
    const row = await this.repository.findById(tenantId, id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `PDF export job '${id}' was not found.`,
        404,
      );
    }
    return row;
  }

  async createExportJob(
    ctx: PdfExportActorContext & { idempotencyKey: string },
    input: CreatePdfExportJobInput,
  ): Promise<{
    row: CoreStateRow<PdfExportJobPayload>;
    idempotentReplay: boolean;
    event: CloudEventEnvelope<PdfExportEventData>;
  }> {
    this.enforceRateLimit(ctx.tenantId, 1);

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      ctx.idempotencyKey,
    );
    if (existing) {
      const replayEvent = buildCloudEvent<PdfExportEventData>({
        source: PDF_EXPORT_SOURCE,
        type: PDF_EXPORT_EVENT_TYPE,
        subject: existing.id,
        tenantId: ctx.tenantId,
        auditChecksum: existing.audit_checksum,
        data: {
          featureId: PDF_EXPORT_FEATURE_ID,
          jobId: existing.id,
          action: "replayed",
          status: existing.status,
          renderMode: existing.payload_json.renderMode,
          manifestSha256: existing.payload_json.manifest.manifestSha256,
          renderLatencyMs: existing.payload_json.renderLatencyMs,
          withinRenderSla: existing.payload_json.withinRenderSla,
          version: existing.version,
        },
      });
      return {
        row: existing,
        idempotentReplay: true,
        event: replayEvent,
      };
    }

    const strategy = this.resolveRenderStrategy(
      ctx.tenantId,
      input.simulateDegraded,
    );
    const branding = normalizeBrandingConfig(input.branding);
    const payload = renderDeterministicBrandedReport({
      templateId: input.templateId,
      reportTitle: input.reportTitle,
      candidateRef: input.candidateRef,
      sessionId: input.sessionId,
      locale: input.locale,
      pageSize: input.pageSize,
      orientation: input.orientation,
      conformance: input.conformance,
      branding,
      sections: input.sections,
      metadata: input.metadata,
      renderMode: strategy.renderMode,
      degradedReason: strategy.degradedReason,
    });

    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      idempotencyKey: ctx.idempotencyKey,
      status: strategy.status,
      manifestSha256: payload.manifest.manifestSha256,
    });

    const row = await this.repository.insert({
      id,
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      idempotency_key: ctx.idempotencyKey,
      status: strategy.status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: PDF_EXPORT_FEATURE_ID,
      resource_id: row.id,
      units_consumed: Math.max(1, payload.manifest.estimatedPageCount),
      event_type: PDF_EXPORT_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent<PdfExportEventData>({
      source: PDF_EXPORT_SOURCE,
      type: PDF_EXPORT_EVENT_TYPE,
      subject: row.id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: {
        featureId: PDF_EXPORT_FEATURE_ID,
        jobId: row.id,
        action: "created",
        status: row.status,
        renderMode: payload.renderMode,
        manifestSha256: payload.manifest.manifestSha256,
        renderLatencyMs: payload.renderLatencyMs,
        withinRenderSla: payload.withinRenderSla,
        version: row.version,
      },
    });

    return {
      row,
      idempotentReplay: false,
      event,
    };
  }

  async updateExportJob(
    ctx: PdfExportActorContext,
    input: UpdatePdfExportJobInput,
  ): Promise<{
    row: CoreStateRow<PdfExportJobPayload>;
    event: CloudEventEnvelope<PdfExportEventData>;
  }> {
    this.enforceRateLimit(ctx.tenantId, 1);

    const existing = await this.repository.findById(ctx.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `PDF export job '${input.id}' was not found.`,
        404,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new DomainError(
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version mismatch: expected ${input.expectedVersion}, actual ${existing.version}.`,
        409,
        {
          expectedVersion: input.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const prev = existing.payload_json;
    const strategy = this.resolveRenderStrategy(
      ctx.tenantId,
      input.simulateDegraded ?? false,
    );
    const mergedBranding = normalizeBrandingConfig(
      input.branding ?? prev.branding,
    );

    const payload = renderDeterministicBrandedReport({
      templateId: prev.templateId,
      reportTitle: input.reportTitle ?? prev.reportTitle,
      candidateRef: prev.candidateRef,
      sessionId: prev.sessionId,
      locale: input.locale ?? prev.locale,
      pageSize: input.pageSize ?? prev.pageSize,
      orientation: input.orientation ?? prev.orientation,
      conformance: input.conformance ?? prev.conformance,
      branding: mergedBranding,
      sections: input.sections ?? prev.sections,
      metadata: input.metadata ?? prev.metadata,
      renderMode: strategy.renderMode,
      degradedReason: strategy.degradedReason,
    });

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      expectedVersion: input.expectedVersion,
      status: strategy.status,
      manifestSha256: payload.manifest.manifestSha256,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: strategy.status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "OPTIMISTIC_LOCK_CONFLICT",
        `Concurrent update conflict for job '${input.id}' at version ${input.expectedVersion}.`,
        409,
        { expectedVersion: input.expectedVersion },
      );
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: PDF_EXPORT_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: Math.max(1, payload.manifest.estimatedPageCount),
      event_type: PDF_EXPORT_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent<PdfExportEventData>({
      source: PDF_EXPORT_SOURCE,
      type: PDF_EXPORT_EVENT_TYPE,
      subject: updated.id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: {
        featureId: PDF_EXPORT_FEATURE_ID,
        jobId: updated.id,
        action: "updated",
        status: updated.status,
        renderMode: payload.renderMode,
        manifestSha256: payload.manifest.manifestSha256,
        renderLatencyMs: payload.renderLatencyMs,
        withinRenderSla: payload.withinRenderSla,
        version: updated.version,
      },
    });

    return { row: updated, event };
  }

  async deleteExportJob(
    ctx: PdfExportActorContext,
    id: string,
  ): Promise<{
    deleted: true;
    id: string;
    event: CloudEventEnvelope<PdfExportEventData>;
  }> {
    this.enforceRateLimit(ctx.tenantId, 1);

    const deleted = await this.repository.deleteById(ctx.tenantId, id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `PDF export job '${id}' was not found.`,
        404,
      );
    }

    const auditChecksum = computeSha256Hex({
      action: "deleted",
      id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
    });

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: PDF_EXPORT_FEATURE_ID,
      resource_id: id,
      units_consumed: 1,
      event_type: PDF_EXPORT_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent<PdfExportEventData>({
      source: PDF_EXPORT_SOURCE,
      type: PDF_EXPORT_EVENT_TYPE,
      subject: id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: {
        featureId: PDF_EXPORT_FEATURE_ID,
        jobId: id,
        action: "deleted",
        status: "DELETED",
      },
    });

    return { deleted: true, id, event };
  }
}
