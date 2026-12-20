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
  evaluateCiQualitySnapshot,
  updateCiQualitySnapshot,
} from "./automated_contract_load_regression_ci_suite_adapter";
import type {
  CiQualitySnapshotPayload,
  CreateCiSnapshotInput,
  UpdateCiSnapshotInput,
} from "./automated_contract_load_regression_ci_suite_schema";

export const F15_EVENT_TYPE =
  "com.vitatalent.r04.automated_contract_load_regression_ci_suite.v1";

export interface CiSnapshotServiceResult {
  record: CoreStateRow<CiQualitySnapshotPayload>;
  event: CloudEventEnvelope<CiQualitySnapshotPayload>;
  replayed: boolean;
}

export class AutomatedCiSuiteService {
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(
    private readonly deps: {
      repository: CoreStateRepository<CiQualitySnapshotPayload>;
      circuitBreaker?: TenantCircuitBreaker;
      rateLimiter?: TenantTokenBucketLimiter;
    },
  ) {
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async recordSnapshot(
    principal: AuthenticatedPrincipal,
    input: CreateCiSnapshotInput,
    idempotencyKey: string,
  ): Promise<CiSnapshotServiceResult> {
    const rate = this.rateLimiter.consume(principal.tenantId);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for CI quality snapshots.",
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
          source: "/api/v2/rj_interview/automated-contract-load-regression-ci-suite",
          type: F15_EVENT_TYPE,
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
    const payload = evaluateCiQualitySnapshot(
      input,
      degraded,
      degraded ? "SES-2 offline CI snapshot mode active" : undefined,
    );
    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: principal.tenantId,
      idempotencyKey,
      commitSha: payload.commitSha,
      contractDigest: payload.contractDigest,
      overallVerdict: payload.overallVerdict,
    });

    const record = await this.deps.repository.insert({
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: idempotencyKey,
      status: degraded
        ? "DEGRADED"
        : payload.overallVerdict === "PASS"
          ? "COMPLETED"
          : "FAILED",
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.deps.repository.recordUsage({
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      feature_id: "R04-F15",
      resource_id: record.id,
      units_consumed: 1,
      event_type: F15_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    return {
      record,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/automated-contract-load-regression-ci-suite",
        type: F15_EVENT_TYPE,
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
  ): Promise<CoreStateRow<CiQualitySnapshotPayload>[]> {
    return this.deps.repository.listByTenant(principal.tenantId, limit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<CiQualitySnapshotPayload>> {
    const row = await this.deps.repository.findById(principal.tenantId, id);
    if (!row) {
      throw new DomainError("NOT_FOUND", "CI quality snapshot not found.", 404);
    }
    return row;
  }

  async updateSnapshot(
    principal: AuthenticatedPrincipal,
    input: UpdateCiSnapshotInput,
  ): Promise<CiSnapshotServiceResult> {
    const existing = await this.deps.repository.findById(principal.tenantId, input.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", "CI quality snapshot not found.", 404);
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const nextPayload = updateCiQualitySnapshot(
      existing.payload_json,
      input,
      degraded,
      degraded ? "SES-2 offline CI snapshot mode active" : undefined,
    );
    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: principal.tenantId,
      prevChecksum: existing.audit_checksum,
      version: input.expectedVersion + 1,
      reviewerSignOff: nextPayload.reviewerSignOff ?? null,
    });

    const updated = await this.deps.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: degraded ? "DEGRADED" : existing.status,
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
        source: "/api/v2/rj_interview/automated-contract-load-regression-ci-suite",
        type: F15_EVENT_TYPE,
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
      throw new DomainError("NOT_FOUND", "CI quality snapshot not found.", 404);
    }
  }
}
