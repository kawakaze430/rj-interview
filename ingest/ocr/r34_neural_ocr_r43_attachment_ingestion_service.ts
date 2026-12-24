import crypto from "node:crypto";
import {
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  buildCloudEvent,
  computeSha256Hex,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import { runOcrExtraction } from "./r34_neural_ocr_r43_attachment_ingestion_adapter";
import {
  OCR_INGESTION_EVENT_SOURCE,
  OCR_INGESTION_EVENT_TYPE,
  OCR_INGESTION_FEATURE_ID,
  OCR_INGESTION_TABLE_NAME,
  type CreateOcrIngestionInput,
  type OcrExtractionPayload,
  type UpdateOcrIngestionInput,
} from "./r34_neural_ocr_r43_attachment_ingestion_schema";

export interface OcrIngestionServiceDeps {
  repository?: CoreStateRepository<OcrExtractionPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface OcrIngestionContext {
  tenantId: string;
  actorId: string;
}

export interface OcrIngestResult {
  data: CoreStateRow<OcrExtractionPayload>;
  event: CloudEventEnvelope<OcrExtractionPayload>;
  replayed: boolean;
}

export interface OcrUpdateResult {
  data: CoreStateRow<OcrExtractionPayload>;
  event: CloudEventEnvelope<OcrExtractionPayload>;
}

export interface OcrDeleteResult {
  deleted: boolean;
  id: string;
}

export class OcrIngestionService {
  private readonly repository: CoreStateRepository<OcrExtractionPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: OcrIngestionServiceDeps = {}) {
    this.repository =
      deps.repository ??
      createSupabaseStateRepository<OcrExtractionPayload>(
        OCR_INGESTION_TABLE_NAME,
      );
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant OCR ingestion rate limit exceeded.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  async listJobs(
    tenantId: string,
    limit = 50,
  ): Promise<CoreStateRow<OcrExtractionPayload>[]> {
    return this.repository.listByTenant(tenantId, limit);
  }

  async getJob(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<OcrExtractionPayload> | null> {
    return this.repository.findById(tenantId, id);
  }

  async ingestAttachment(
    ctx: OcrIngestionContext & { idempotencyKey: string },
    input: CreateOcrIngestionInput,
  ): Promise<OcrIngestResult> {
    this.enforceRateLimit(ctx.tenantId);

    const existing = await this.repository.findByIdempotencyKey(
      ctx.tenantId,
      ctx.idempotencyKey,
    );
    if (existing) {
      const replayEvent = buildCloudEvent<OcrExtractionPayload>({
        source: OCR_INGESTION_EVENT_SOURCE,
        type: OCR_INGESTION_EVENT_TYPE,
        subject: existing.id,
        tenantId: ctx.tenantId,
        auditChecksum: existing.audit_checksum,
        data: existing.payload_json,
      });
      return {
        data: existing,
        event: replayEvent,
        replayed: true,
      };
    }

    const circuitOpen = this.circuitBreaker.isOpen(ctx.tenantId);
    const forceDegraded = input.simulateDegraded || circuitOpen;

    try {
      const extraction = runOcrExtraction({
        rawText: input.rawText,
        pageCount: input.pageCount,
        estimatedConfidence: input.estimatedConfidence,
        layoutComplexity: input.layoutComplexity,
        hasTables: input.hasTables,
        tables: input.tables,
        preferredEngine: input.preferredEngine,
        forceDegraded,
      });

      const jobId = crypto.randomUUID();
      const status: CoreExecutionStatus = extraction.degraded
        ? "DEGRADED"
        : "COMPLETED";

      const payload: OcrExtractionPayload = {
        featureId: OCR_INGESTION_FEATURE_ID,
        attachmentName: input.attachmentName,
        mimeType: input.mimeType,
        contentSha256: extraction.contentSha256,
        pageCount: input.pageCount,
        layoutComplexity: input.layoutComplexity,
        engine: extraction.engine,
        engineRoutingReason: extraction.engineRoutingReason,
        degraded: extraction.degraded,
        extractedText: extraction.extractedText,
        wordCount: extraction.wordCount,
        averageConfidence: extraction.averageConfidence,
        boundingBoxes: extraction.boundingBoxes,
        markdownTables: extraction.markdownTables,
        processingMs: extraction.processingMs,
        msPerPage: extraction.msPerPage,
        withinCpuFastPathSla: extraction.withinCpuFastPathSla,
        candidateId: input.candidateId ?? null,
        interviewId: input.interviewId ?? null,
        reviewNotes: null,
        metadata: input.metadata ?? {},
      };

      const auditChecksum = computeSha256Hex({
        id: jobId,
        tenantId: ctx.tenantId,
        actorId: ctx.actorId,
        idempotencyKey: ctx.idempotencyKey,
        status,
        payload,
      });

      const row = await this.repository.insert({
        id: jobId,
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        idempotency_key: ctx.idempotencyKey,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });

      await this.repository.recordUsage({
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        feature_id: OCR_INGESTION_FEATURE_ID,
        resource_id: row.id,
        units_consumed: input.pageCount,
        event_type: OCR_INGESTION_EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      if (!extraction.degraded) {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }

      const event = buildCloudEvent<OcrExtractionPayload>({
        source: OCR_INGESTION_EVENT_SOURCE,
        type: OCR_INGESTION_EVENT_TYPE,
        subject: row.id,
        tenantId: ctx.tenantId,
        auditChecksum: row.audit_checksum,
        data: row.payload_json,
      });

      return {
        data: row,
        event,
        replayed: false,
      };
    } catch (error) {
      if (!(error instanceof DomainError && error.status < 500)) {
        this.circuitBreaker.recordFailure(ctx.tenantId);
      }
      throw error;
    }
  }

  async updateJob(
    ctx: OcrIngestionContext,
    input: UpdateOcrIngestionInput,
  ): Promise<OcrUpdateResult> {
    this.enforceRateLimit(ctx.tenantId);

    const existing = await this.repository.findById(ctx.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `OCR extraction job '${input.id}' not found.`,
        404,
      );
    }

    const shouldReextract =
      input.rawText !== undefined ||
      input.estimatedConfidence !== undefined ||
      input.layoutComplexity !== undefined ||
      input.preferredEngine !== undefined ||
      input.hasTables !== undefined ||
      input.tables !== undefined ||
      input.simulateDegraded !== undefined;

    let nextPayload: OcrExtractionPayload = {
      ...existing.payload_json,
      reviewNotes:
        input.reviewNotes !== undefined
          ? input.reviewNotes
          : existing.payload_json.reviewNotes,
    };
    let nextStatus: CoreExecutionStatus = input.status ?? existing.status;

    if (shouldReextract) {
      const circuitOpen = this.circuitBreaker.isOpen(ctx.tenantId);
      const forceDegraded = Boolean(input.simulateDegraded) || circuitOpen;
      const layoutComplexity =
        input.layoutComplexity ?? existing.payload_json.layoutComplexity;
      const hasTables =
        input.hasTables ?? existing.payload_json.markdownTables.length > 0;
      const rawText = input.rawText ?? existing.payload_json.extractedText;

      const extraction = runOcrExtraction({
        rawText,
        pageCount: existing.payload_json.pageCount,
        estimatedConfidence:
          input.estimatedConfidence ?? existing.payload_json.averageConfidence,
        layoutComplexity,
        hasTables,
        tables: input.tables,
        preferredEngine: input.preferredEngine,
        forceDegraded,
      });

      nextPayload = {
        ...nextPayload,
        contentSha256: extraction.contentSha256,
        layoutComplexity,
        engine: extraction.engine,
        engineRoutingReason: extraction.engineRoutingReason,
        degraded: extraction.degraded,
        extractedText: extraction.extractedText,
        wordCount: extraction.wordCount,
        averageConfidence: extraction.averageConfidence,
        boundingBoxes: extraction.boundingBoxes,
        markdownTables: extraction.markdownTables,
        processingMs: extraction.processingMs,
        msPerPage: extraction.msPerPage,
        withinCpuFastPathSla: extraction.withinCpuFastPathSla,
      };
      nextStatus =
        input.status ?? (extraction.degraded ? "DEGRADED" : "COMPLETED");
    }

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payload: nextPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: existing.id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict for job '${input.id}' at version ${input.expectedVersion}.`,
        409,
        { id: input.id, expectedVersion: input.expectedVersion },
      );
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: OCR_INGESTION_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: OCR_INGESTION_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    const event = buildCloudEvent<OcrExtractionPayload>({
      source: OCR_INGESTION_EVENT_SOURCE,
      type: OCR_INGESTION_EVENT_TYPE,
      subject: updated.id,
      tenantId: ctx.tenantId,
      auditChecksum: updated.audit_checksum,
      data: updated.payload_json,
    });

    return {
      data: updated,
      event,
    };
  }

  async deleteJob(
    ctx: OcrIngestionContext,
    id: string,
  ): Promise<OcrDeleteResult> {
    this.enforceRateLimit(ctx.tenantId);

    const deleted = await this.repository.deleteById(ctx.tenantId, id);
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `OCR extraction job '${id}' not found.`,
        404,
      );
    }

    return { deleted: true, id };
  }
}

export function createOcrIngestionService(
  deps: OcrIngestionServiceDeps = {},
): OcrIngestionService {
  return new OcrIngestionService(deps);
}
