import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const LOW_BW_RECOVERY_FEATURE_ID = "R04-F56" as const;
export const LOW_BW_RECOVERY_EVENT_TYPE =
  "com.vitatalent.r04.low_bandwidth_audio_first_resilience_recovery.v1" as const;
export const LOW_BW_RECOVERY_EVENT_SOURCE =
  "/api/v2/rj_interview/low-bandwidth-audio-first-resilience-recovery" as const;
export const LOW_BW_RECOVERY_TABLE_NAME = "rj_interview_low_bw_recovery_f56" as const;
export const OPUS_FALLBACK_KBPS = 16;
export const MAX_SURVIVED_DISCONNECT_SEC = 60;

export const CreateLowBwRecoverySchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  networkProfile: z.enum(["BROADBAND", "LTE", "3G", "FLAKY_WIFI"]),
  disconnectDurationSec: z.number().min(0).max(600).default(0),
  bufferedTurnIds: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  replayedTurnIds: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  codeSnapshotSha256: z.string().trim().max(128).optional(),
  reconnectedCodeSnapshotSha256: z.string().trim().max(128).optional(),
  lastQuestionId: z.string().trim().min(1).max(120),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateLowBwRecoverySchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  replayedTurnIds: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteLowBwRecoverySchema = z.object({
  id: z.string().uuid(),
});

export type CreateLowBwRecoveryInput = z.input<typeof CreateLowBwRecoverySchema>;
export type CreateLowBwRecoveryParsed = z.output<typeof CreateLowBwRecoverySchema>;

export interface LowBwRecoveryPayload {
  candidateSessionId: string;
  networkProfile: "BROADBAND" | "LTE" | "3G" | "FLAKY_WIFI";
  mediaMode: "VIDEO_HD" | "OPUS_16KBPS_AUDIO_FIRST" | "OFFLINE_INDEXEDDB_CHECKPOINT";
  targetBitrateKbps: number;
  disconnectDurationSec: number;
  withinDisconnectSurvivalWindow: boolean;
  bufferedTurnsCount: number;
  replayedTurnsCount: number;
  lostTurnsCount: number;
  codeStateIntact: boolean;
  zeroStateLoss: boolean;
  lastQuestionId: string;
  checkpointDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type LowBwRecoveryRow = CoreStateRow<LowBwRecoveryPayload>;
