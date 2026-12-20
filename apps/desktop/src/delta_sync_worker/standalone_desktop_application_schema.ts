import { z } from "zod";
import type { CoreStateRow } from "../../../../core/shared/production_kernel";

export const DESKTOP_FEATURE_ID = "R04-F39" as const;
export const DESKTOP_EVENT_TYPE =
  "com.vitatalent.r04.standalone_desktop_application.v1" as const;
export const DESKTOP_EVENT_SOURCE =
  "/api/v2/rj_interview/standalone-desktop-application" as const;
export const DESKTOP_TABLE_NAME = "rj_interview_desktop_sync_state_f39" as const;
export const DESKTOP_IPC_CHANNEL =
  "invoke://local/standalone_desktop_app_aural_private_prep_deskto/sync" as const;
export const DESKTOP_COLD_LAUNCH_SLA_MS = 1500;
export const DESKTOP_IDLE_RAM_SLA_MB = 180;

export const OsPlatformSchema = z.enum(["windows", "macos", "linux"]);

export const PendingOpActionSchema = z.enum(["INSERT", "UPDATE", "DELETE"]);

export const PendingOpSchema = z.object({
  opId: z.string().trim().min(1).max(128),
  tableName: z.string().trim().min(1).max(128),
  action: PendingOpActionSchema,
  localClock: z.number().int().nonnegative(),
  checksumSha256: z.string().regex(/^(sha256:)?[a-f0-9]{64}$/i),
});

export const CreateStandaloneDesktopSyncSchema = z.object({
  deviceId: z.string().trim().min(1).max(128),
  osPlatform: OsPlatformSchema,
  appVersion: z.string().trim().min(1).max(64),
  lastSeq: z.number().int().nonnegative(),
  pendingOps: z.array(PendingOpSchema).max(500).default([]),
  airGappedKioskMode: z.boolean().default(false),
  sqlCipherEncrypted: z.boolean().default(true),
  coldLaunchMs: z.number().nonnegative().max(60000).default(820),
  idleRamMb: z.number().nonnegative().max(16384).default(124),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateStandaloneDesktopSyncSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  appVersion: z.string().trim().min(1).max(64).optional(),
  airGappedKioskMode: z.boolean().optional(),
  sqlCipherEncrypted: z.boolean().optional(),
  coldLaunchMs: z.number().nonnegative().max(60000).optional(),
  idleRamMb: z.number().nonnegative().max(16384).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteStandaloneDesktopSyncSchema = z.object({
  id: z.string().uuid(),
});

export type OsPlatform = z.infer<typeof OsPlatformSchema>;
export type PendingOpAction = z.infer<typeof PendingOpActionSchema>;
export type PendingOp = z.infer<typeof PendingOpSchema>;
export type CreateStandaloneDesktopSyncInput = z.input<
  typeof CreateStandaloneDesktopSyncSchema
>;
export type CreateStandaloneDesktopSyncParsed = z.output<
  typeof CreateStandaloneDesktopSyncSchema
>;

export type DesktopSyncMode = "DELTA_SYNC_ACTIVE" | "LOCAL_SQLCIPHER_AIRGAP_HOLD";

export interface StandaloneDesktopSyncPayload {
  deviceId: string;
  osPlatform: OsPlatform;
  appVersion: string;
  lastSeq: number;
  nextSeq: number;
  appliedOpsCount: number;
  deduplicatedOpsCount: number;
  conflictDiffsCount: number;
  pendingOps: PendingOp[];
  airGappedKioskMode: boolean;
  sqlCipherEncrypted: boolean;
  coldLaunchMs: number;
  idleRamMb: number;
  withinDesktopSla: boolean;
  ipcChannel: typeof DESKTOP_IPC_CHANNEL;
  syncMode: DesktopSyncMode;
  syncManifestDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type StandaloneDesktopSyncRow = CoreStateRow<StandaloneDesktopSyncPayload>;
