import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const PSTN_WHATSAPP_SCREENING_FEATURE_ID = "R04-F74" as const;
export const PSTN_WHATSAPP_SCREENING_EVENT_TYPE =
  "com.vitatalent.r04.high_volume_voice_first_pstn_whatsapp_screening.v1" as const;
export const PSTN_WHATSAPP_SCREENING_EVENT_SOURCE =
  "/api/v2/rj_interview/high-volume-voice-first-pstn-whatsapp-screening" as const;
export const PSTN_WHATSAPP_SCREENING_TABLE_NAME =
  "rj_interview_pstn_whatsapp_screening_f74" as const;

export const LATENCY_SLA_MS = 350;
export const CONCURRENCY_TARGET = 5000;
export const ADVANCE_THRESHOLD_SCORE = 75;

export const ScreeningChannelSchema = z.enum(["SIP_PSTN", "WHATSAPP_VOICE_NOTE"]);
export type ScreeningChannel = z.infer<typeof ScreeningChannelSchema>;

export const RelayModeSchema = z.enum(["REALTIME_VOICE_FIRST", "ASYNC_VOICEMAIL_FALLBACK"]);
export type RelayMode = z.infer<typeof RelayModeSchema>;

export const CandidateResponseSchema = z.object({
  questionId: z.string().trim().min(1).max(128),
  availabilityConfirmed: z.boolean(),
  certificationVerified: z.boolean(),
  verbalClarityScore: z.number().min(0).max(100),
  transcriptExcerpt: z.string().trim().min(1).max(2000),
});
export type CandidateResponse = z.infer<typeof CandidateResponseSchema>;

export const CreatePstnWhatsappScreeningSchema = z.object({
  campaignId: z.string().trim().min(1).max(128),
  channel: ScreeningChannelSchema,
  languageCode: z.string().trim().min(2).max(16),
  concurrentScreensActive: z.number().int().min(1).max(10000),
  turnLatencyMs: z.number().min(1).max(10000),
  candidateResponses: z.array(CandidateResponseSchema).min(1).max(50),
  webhookSignatureHex: z.string().trim().min(1).max(256).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdatePstnWhatsappScreeningSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeletePstnWhatsappScreeningSchema = z.object({
  id: z.string().uuid(),
});

export const ScreeningStatusFilterSchema = z.enum([
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "DEGRADED",
  "FAILED",
]);

export type CreatePstnWhatsappScreeningInput = z.input<typeof CreatePstnWhatsappScreeningSchema>;
export type CreatePstnWhatsappScreeningParsed = z.output<typeof CreatePstnWhatsappScreeningSchema>;

export interface PstnWhatsappScreeningPayload {
  campaignId: string;
  channel: ScreeningChannel;
  languageCode: string;
  concurrentScreensActive: number;
  turnLatencyMs: number;
  candidateResponseCount: number;
  candidateResponses: CandidateResponse[];
  availabilityScorePct: number;
  certificationPassRatePct: number;
  avgVerbalClarityPct: number;
  frontlineReadinessScore: number;
  within350msLatencySla: boolean;
  meets5kConcurrencyTarget: boolean;
  recommendedAdvance: boolean;
  webhookVerified: boolean;
  relayMode: RelayMode;
  screeningDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PstnWhatsappScreeningRow = CoreStateRow<PstnWhatsappScreeningPayload>;
