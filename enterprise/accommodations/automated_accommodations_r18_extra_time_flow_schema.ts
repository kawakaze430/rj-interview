import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const ACCOMMODATIONS_FEATURE_ID = "R04-F70" as const;
export const ACCOMMODATIONS_EVENT_TYPE =
  "com.vitatalent.r04.automated_accommodations_r18_extra_time_flow.v1" as const;
export const ACCOMMODATIONS_EVENT_SOURCE =
  "/api/v2/rj_interview/automated-accommodations-r18-extra-time-flow" as const;
export const ACCOMMODATIONS_TABLE_NAME = "rj_interview_accommodations_r18_f70" as const;

export const CreateAccommodationSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  baseDurationMinutes: z.number().int().min(15).max(240).default(60),
  timerMultiplier: z.union([z.literal(1), z.literal(1.5), z.literal(2)]).default(1.5),
  screenReaderMode: z.boolean().default(false),
  liveCaptionsEnabled: z.boolean().default(true),
  textOnlyMode: z.boolean().default(false),
  complianceFramework: z.enum(["ADA", "EAA", "EQUALITY_ACT_UK"]).default("ADA"),
  // Optional private HR reason — hashed/redacted immediately, NEVER persisted or exposed to panel.
  privateMedicalReasonNote: z.string().trim().max(500).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateAccommodationSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  timerMultiplier: z.union([z.literal(1), z.literal(1.5), z.literal(2)]).optional(),
  liveCaptionsEnabled: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteAccommodationSchema = z.object({
  id: z.string().uuid(),
});

export type CreateAccommodationInput = z.input<typeof CreateAccommodationSchema>;
export type CreateAccommodationParsed = z.output<typeof CreateAccommodationSchema>;

export interface AccommodationPayload {
  candidateSessionId: string;
  flowMode: "R18_AUTO_SLOT_EXTEND" | "ROOM_CONFIG_ONLY_FALLBACK";
  baseDurationMinutes: number;
  timerMultiplier: 1 | 1.5 | 2;
  extendedDurationMinutes: number;
  screenReaderMode: boolean;
  liveCaptionsEnabled: boolean;
  textOnlyMode: boolean;
  complianceFramework: "ADA" | "EAA" | "EQUALITY_ACT_UK";
  medicalReasonHiddenFromPanel: true;
  privateTokenDigestSha256: string;
  complianceLogDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type AccommodationRow = CoreStateRow<AccommodationPayload>;
