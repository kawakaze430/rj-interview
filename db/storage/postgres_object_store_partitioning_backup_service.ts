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
  buildPartitionAndBackupPlan,
  updatePartitionBackupCatalog,
} from "./postgres_object_store_partitioning_backup_adapter";
import type {
  CreatePartitionBackupInput,
  PartitionCatalogPayload,
  UpdatePartitionBackupInput,
} from "./postgres_object_store_partitioning_backup_schema";

export const F17_FEATURE_ID = "R04-F17";
export const F17_EVENT_TYPE =
  "com.vitatalent.r04.postgres_object_store_partitioning_backup.v1";
export const F17_EVENT_SOURCE =
  "/api/v2/rj_interview/postgres-object-store-partitioning-backup";

export interface PartitionBackupServiceResult {
  record: CoreStateRow<PartitionCatalogPayload>;
  event: CloudEventEnvelope<PartitionCatalogPayload>;
  replayed: boolean;
}

export class PostgresObjectStorePartitioningBackupService {
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(
    private readonly deps: {
      repository: CoreStateRepository<PartitionCatalogPayload>;
      circuitBreaker?: TenantCircuitBreaker;
      rateLimiter?: TenantTokenBucketLimiter;
    },
  ) {
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async createPlan(
    principal: AuthenticatedPrincipal,
    input: CreatePartitionBackupInput,
    idempotencyKey: string,
  ): Promise<PartitionBackupServiceResult> {
    const rate = this.rateLimiter.consume(principal.tenantId);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for Postgres/Object-Store Partitioning & Backup.",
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
          source: F17_EVENT_SOURCE,
          type: F17_EVENT_TYPE,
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
    const payload = buildPartitionAndBackupPlan(
      principal.tenantId,
      input,
      degraded,
      degraded
        ? "SES-2 local metadata-only backup fallback active"
        : undefined,
    );

    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: principal.tenantId,
      idempotencyKey,
      partitionKey: payload.partitionPlan.partitionKey,
      manifestSha256: payload.backupManifest.manifestSha256,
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
      feature_id: F17_FEATURE_ID,
      resource_id: record.id,
      units_consumed: 1,
      event_type: F17_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    return {
      record,
      event: buildCloudEvent({
        source: F17_EVENT_SOURCE,
        type: F17_EVENT_TYPE,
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
  ): Promise<CoreStateRow<PartitionCatalogPayload>[]> {
    return this.deps.repository.listByTenant(principal.tenantId, limit);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<PartitionCatalogPayload>> {
    const row = await this.deps.repository.findById(principal.tenantId, id);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        "Partition backup catalog entry not found.",
        404,
      );
    }
    return row;
  }

  async updatePlan(
    principal: AuthenticatedPrincipal,
    input: UpdatePartitionBackupInput,
  ): Promise<PartitionBackupServiceResult> {
    const existing = await this.deps.repository.findById(
      principal.tenantId,
      input.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        "Partition backup catalog entry not found.",
        404,
      );
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const nextPayload = updatePartitionBackupCatalog(
      existing.payload_json,
      input,
      degraded,
      degraded
        ? "SES-2 local metadata-only backup fallback active"
        : undefined,
    );

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: principal.tenantId,
      prevChecksum: existing.audit_checksum,
      version: input.expectedVersion + 1,
      manifestSha256: nextPayload.backupManifest.manifestSha256,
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
        source: F17_EVENT_SOURCE,
        type: F17_EVENT_TYPE,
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
      throw new DomainError(
        "NOT_FOUND",
        "Partition backup catalog entry not found.",
        404,
      );
    }
  }
}
