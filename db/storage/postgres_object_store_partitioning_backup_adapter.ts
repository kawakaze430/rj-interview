import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import type {
  CreatePartitionBackupInput,
  PartitionCatalogPayload,
  UpdatePartitionBackupInput,
} from "./postgres_object_store_partitioning_backup_schema";

export function createPartitionCatalogSupabaseRepository(): CoreStateRepository<PartitionCatalogPayload> {
  return createSupabaseStateRepository<PartitionCatalogPayload>(
    "rj_interview_storage_partition_catalog_f17",
  );
}

export function computeDeterministicShardBucket(
  tenantId: string,
  bucketCount: number,
): number {
  const safeBuckets = Math.max(1, Math.floor(bucketCount));
  const digest = crypto.createHash("sha256").update(tenantId, "utf8").digest();
  return digest.readUInt32BE(0) % safeBuckets;
}

function sanitizeIdentifierSegment(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized.length > 0 ? normalized : "default";
}

export function buildPartitionAndBackupPlan(
  tenantId: string,
  input: CreatePartitionBackupInput,
  degradedMode: boolean,
  fallbackReason?: string,
): PartitionCatalogPayload {
  const t0 = performance.now();
  const shardBucketIndex = computeDeterministicShardBucket(
    tenantId,
    input.bucketCount,
  );
  const bucketLabel = String(shardBucketIndex).padStart(4, "0");
  const partitionKey = `${tenantId}:b${bucketLabel}:${input.timeRangeStart}..${input.timeRangeEnd}`;
  const tableSegment = sanitizeIdentifierSegment(input.tableName).slice(0, 40);
  const rangeSegment = sanitizeIdentifierSegment(
    input.timeRangeStart.slice(0, 10),
  ).slice(0, 16);
  const partitionName = `${tableSegment}_p${bucketLabel}_${rangeSegment}`;

  const objectStorePrefix = `backups/${sanitizeIdentifierSegment(tenantId)}/${partitionName}`;
  const totalSizeBytes = input.backupObjects.reduce(
    (sum, obj) => sum + obj.sizeBytes,
    0,
  );
  const backupMode = degradedMode
    ? "local_metadata_fallback"
    : "postgres_and_object_store";
  const backupStatus = degradedMode ? "SCHEDULED" : "VERIFIED";

  const manifestSha256 = computeSha256Hex({
    tenantId,
    tableName: input.tableName,
    partitionStrategy: input.partitionStrategy,
    bucketCount: input.bucketCount,
    shardBucketIndex,
    partitionKey,
    partitionName,
    objectStoreBucket: input.objectStoreBucket,
    objectStorePrefix,
    retentionDays: input.retentionDays,
    backupMode,
    objects: input.backupObjects.map((obj) => ({
      objectKey: obj.objectKey,
      sizeBytes: obj.sizeBytes,
      contentSha256: obj.contentSha256 ?? null,
      storageClass: obj.storageClass,
    })),
  });

  const latencyMs = Number((performance.now() - t0).toFixed(3));

  return {
    partitionPlan: {
      tableName: input.tableName,
      partitionStrategy: input.partitionStrategy,
      bucketCount: input.bucketCount,
      shardBucketIndex,
      partitionKey,
      partitionName,
      timeRangeStart: input.timeRangeStart,
      timeRangeEnd: input.timeRangeEnd,
    },
    backupManifest: {
      manifestId: crypto.randomUUID(),
      objectStoreBucket: input.objectStoreBucket,
      objectStorePrefix,
      objectCount: input.backupObjects.length,
      totalSizeBytes,
      retentionDays: input.retentionDays,
      manifestSha256,
      backupMode,
      backupStatus,
      verifiedAt: new Date().toISOString(),
    },
    latencyMs,
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function updatePartitionBackupCatalog(
  existing: PartitionCatalogPayload,
  input: UpdatePartitionBackupInput,
  degradedMode: boolean,
  fallbackReason?: string,
): PartitionCatalogPayload {
  const nextRetentionDays =
    input.retentionDays ?? existing.backupManifest.retentionDays;
  const nextBackupStatus =
    input.backupStatus ?? existing.backupManifest.backupStatus;
  const nextRestorePointIso =
    input.restorePointIso ?? existing.backupManifest.restorePointIso;
  const nextBackupMode = degradedMode
    ? "local_metadata_fallback"
    : "postgres_and_object_store";

  const nextManifestSha256 = computeSha256Hex({
    previousManifestSha256: existing.backupManifest.manifestSha256,
    partitionKey: existing.partitionPlan.partitionKey,
    objectStoreBucket: existing.backupManifest.objectStoreBucket,
    objectStorePrefix: existing.backupManifest.objectStorePrefix,
    retentionDays: nextRetentionDays,
    backupStatus: nextBackupStatus,
    backupMode: nextBackupMode,
    restorePointIso: nextRestorePointIso ?? null,
  });

  return {
    ...existing,
    backupManifest: {
      ...existing.backupManifest,
      retentionDays: nextRetentionDays,
      backupStatus: nextBackupStatus,
      backupMode: nextBackupMode,
      manifestSha256: nextManifestSha256,
      verifiedAt: new Date().toISOString(),
      ...(nextRestorePointIso !== undefined
        ? { restorePointIso: nextRestorePointIso }
        : {}),
    },
    ...(input.reviewerNotes !== undefined
      ? { reviewerNotes: input.reviewerNotes }
      : {}),
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}
