import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const KEYSTROKE_FORENSICS_FEATURE_ID = "R04-F66" as const;
export const KEYSTROKE_FORENSICS_EVENT_TYPE =
  "com.vitatalent.r04.keystroke_timeline_authorship_forensics.v1" as const;
export const KEYSTROKE_FORENSICS_EVENT_SOURCE =
  "/api/v2/rj_interview/keystroke-timeline-authorship-forensics" as const;
export const KEYSTROKE_FORENSICS_TABLE_NAME = "rj_interview_keystroke_forensics_f66" as const;
export const MAX_COMPACT_LOG_BYTES = 500 * 1024;
export const ANOMALOUS_PASTE_LINE_THRESHOLD = 100;

export const KeystrokeEventSchema = z.object({
  offsetSec: z.number().min(0).max(14400),
  kind: z.enum(["TYPING_BURST", "PASTE", "SYNTAX_FIX", "DEBUG_RUN"]),
  linesAdded: z.number().int().min(0).max(5000),
  charsDelta: z.number().int().min(-50000).max(50000),
  sourceTag: z.enum(["EDITOR_LOCAL", "INTERNAL_CLIPBOARD", "EXTERNAL_CLIPBOARD"]).default("EDITOR_LOCAL"),
});

export const CreateKeystrokeForensicsSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  sessionDurationSec: z.number().min(1).max(14400).default(3600),
  logPayloadBytes: z.number().int().min(1).max(5_000_000).default(180_000),
  events: z.array(KeystrokeEventSchema).min(1).max(500),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateKeystrokeForensicsSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteKeystrokeForensicsSchema = z.object({
  id: z.string().uuid(),
});

export type KeystrokeEvent = z.infer<typeof KeystrokeEventSchema>;
export type CreateKeystrokeForensicsInput = z.input<typeof CreateKeystrokeForensicsSchema>;
export type CreateKeystrokeForensicsParsed = z.output<typeof CreateKeystrokeForensicsSchema>;

export interface KeystrokeForensicsPayload {
  candidateSessionId: string;
  playbackMode: "SCRUBBABLE_OT_TIMELINE_1X_16X" | "SUMMARY_ONLY_FALLBACK";
  sessionDurationSec: number;
  logPayloadBytes: number;
  within500KbLogBudget: boolean;
  totalEventsCount: number;
  anomalousInstantDumpsCount: number;
  debugIterationsCount: number;
  organicAuthorshipRatioPct: number;
  anomalyFlags: string[];
  timelineDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type KeystrokeForensicsRow = CoreStateRow<KeystrokeForensicsPayload>;
