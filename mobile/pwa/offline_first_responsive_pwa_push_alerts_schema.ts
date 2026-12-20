import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const OFFLINE_PWA_FEATURE_ID = "R04-F34" as const;
export const OFFLINE_PWA_EVENT_TYPE =
  "com.vitatalent.r04.offline_first_responsive_pwa_push_alerts.v1" as const;
export const OFFLINE_PWA_EVENT_SOURCE =
  "/api/v2/rj_interview/offline-first-responsive-pwa-push-alerts" as const;
export const OFFLINE_PWA_TABLE_NAME = "rj_interview_mobile_sync_cursors_f34" as const;
export const LIGHTHOUSE_PWA_SLA_MIN_SCORE = 95;

export const StorageEngineSchema = z.enum(["INDEXED_DB", "OPFS"]);
export const MutationOpSchema = z.enum(["UPSERT", "DELETE"]);
export const SyncModeSchema = z.enum(["RECONCILED", "LOCAL_QUEUE_DEFERRED"]);
export const PushDeliveryStateSchema = z.enum(["QUEUED", "DEFERRED", "SKIPPED"]);

export const PendingMutationSchema = z.object({
  mutationId: z.string().trim().min(1).max(160),
  entityType: z.string().trim().min(1).max(120),
  op: MutationOpSchema,
  clientClock: z.number().int().nonnegative(),
  payloadChecksum: z.string().trim().min(1).max(128),
});

export const CreateOfflinePwaSyncSchema = z.object({
  deviceId: z.string().trim().min(1).max(160),
  storageEngine: StorageEngineSchema.default("INDEXED_DB"),
  lastSyncedSeq: z.number().int().nonnegative(),
  pendingMutations: z.array(PendingMutationSchema).max(500).default([]),
  pushEndpoint: z.string().trim().url().optional(),
  lighthousePwaScore: z.number().min(0).max(100).default(98),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateOfflinePwaSyncSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  syncMode: SyncModeSchema.optional(),
  pushDeliveryState: PushDeliveryStateSchema.optional(),
  lighthousePwaScore: z.number().min(0).max(100).optional(),
  lastSyncedSeq: z.number().int().nonnegative().optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteOfflinePwaSyncSchema = z.object({
  id: z.string().uuid(),
});

export type StorageEngine = z.infer<typeof StorageEngineSchema>;
export type MutationOp = z.infer<typeof MutationOpSchema>;
export type SyncMode = z.infer<typeof SyncModeSchema>;
export type PushDeliveryState = z.infer<typeof PushDeliveryStateSchema>;
export type PendingMutation = z.infer<typeof PendingMutationSchema>;
export type CreateOfflinePwaSyncInput = z.input<typeof CreateOfflinePwaSyncSchema>;
export type CreateOfflinePwaSyncParsed = z.output<typeof CreateOfflinePwaSyncSchema>;

export interface OfflinePwaSyncPayload {
  deviceId: string;
  storageEngine: StorageEngine;
  lastSyncedSeq: number;
  nextSyncSeq: number;
  receivedCount: number;
  appliedCount: number;
  deduplicatedCount: number;
  conflictsResolved: number;
  appliedMutationIds: string[];
  pushEndpointHashSha256: string | null;
  pushDeliveryState: PushDeliveryState;
  lighthousePwaScore: number;
  withinLighthouseSla: boolean;
  syncMode: SyncMode;
  degradedMode: boolean;
}

export type OfflinePwaSyncRow = CoreStateRow<OfflinePwaSyncPayload>;
