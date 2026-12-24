import { z } from "zod";

export const BackupObjectEntrySchema = z.object({
  objectKey: z.string().trim().min(1).max(512),
  sizeBytes: z.number().int().min(0),
  contentSha256: z.string().trim().min(8).max(128).optional(),
  storageClass: z
    .enum(["STANDARD", "STANDARD_IA", "GLACIER"])
    .optional()
    .default("STANDARD"),
});

export const CreatePartitionBackupSchema = z.object({
  tableName: z.string().trim().min(1).max(128),
  partitionStrategy: z
    .enum(["tenant_hash_time_range", "time_range", "tenant_hash"])
    .optional()
    .default("tenant_hash_time_range"),
  bucketCount: z.number().int().min(1).max(1024).default(16),
  timeRangeStart: z.string().trim().min(4).max(64),
  timeRangeEnd: z.string().trim().min(4).max(64),
  objectStoreBucket: z.string().trim().min(1).max(128),
  retentionDays: z.number().int().min(1).max(3650).default(90),
  backupObjects: z.array(BackupObjectEntrySchema).max(200).optional().default([]),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdatePartitionBackupSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  backupStatus: z
    .enum(["SCHEDULED", "VERIFIED", "RESTORED", "ARCHIVED"])
    .optional(),
  restorePointIso: z.string().trim().min(4).max(64).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeletePartitionBackupSchema = z.object({
  id: z.string().uuid(),
});

export type BackupObjectEntry = z.infer<typeof BackupObjectEntrySchema>;
export type CreatePartitionBackupInput = z.infer<typeof CreatePartitionBackupSchema>;
export type UpdatePartitionBackupInput = z.infer<typeof UpdatePartitionBackupSchema>;

export interface PartitionPlan {
  tableName: string;
  partitionStrategy: "tenant_hash_time_range" | "time_range" | "tenant_hash";
  bucketCount: number;
  shardBucketIndex: number;
  partitionKey: string;
  partitionName: string;
  timeRangeStart: string;
  timeRangeEnd: string;
}

export interface BackupManifest {
  manifestId: string;
  objectStoreBucket: string;
  objectStorePrefix: string;
  objectCount: number;
  totalSizeBytes: number;
  retentionDays: number;
  manifestSha256: string;
  backupMode: "postgres_and_object_store" | "local_metadata_fallback";
  backupStatus: "SCHEDULED" | "VERIFIED" | "RESTORED" | "ARCHIVED";
  verifiedAt: string;
  restorePointIso?: string;
}

export interface PartitionCatalogPayload {
  partitionPlan: PartitionPlan;
  backupManifest: BackupManifest;
  latencyMs: number;
  reviewerNotes?: string;
  degradedMode: boolean;
  fallbackReason?: string;
}
