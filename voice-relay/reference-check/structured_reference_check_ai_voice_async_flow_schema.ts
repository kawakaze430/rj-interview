import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const REFERENCE_CHECK_FEATURE_ID = "R04-F62" as const;
export const REFERENCE_CHECK_EVENT_TYPE =
  "com.vitatalent.r04.structured_reference_check_ai_voice_async_flow.v1" as const;
export const REFERENCE_CHECK_EVENT_SOURCE =
  "/api/v2/rj_interview/structured-reference-check-ai-voice-async-flow" as const;
export const REFERENCE_CHECK_TABLE_NAME = "rj_interview_reference_checks_f62" as const;
export const SUMMARY_SLA_THRESHOLD_SEC = 120;
export const LOW_SENTIMENT_THRESHOLD = 50;

export const ReferenceCheckChannelSchema = z.enum(["AI_VOICE", "ASYNC_WEB"]);
export type ReferenceCheckChannel = z.infer<typeof ReferenceCheckChannelSchema>;

export const ReferenceCheckFlowModeSchema = z.enum([
  "AI_VOICE",
  "ASYNC_WEB",
  "ASYNC_WEB_FALLBACK",
]);
export type ReferenceCheckFlowMode = z.infer<typeof ReferenceCheckFlowModeSchema>;

export const ReferenceRiskFlagSchema = z.enum([
  "UNVERIFIED_REFEREE_DOMAIN",
  "LOW_SENTIMENT_SIGNAL",
]);
export type ReferenceRiskFlag = z.infer<typeof ReferenceRiskFlagSchema>;

export const ReferenceResponseItemSchema = z.object({
  questionId: z.string().trim().min(1).max(120),
  openQuestionTopic: z.string().trim().min(1).max(200),
  sentimentScore: z.number().min(0).max(100),
  evidenceExcerpt: z.string().trim().min(1).max(2000),
});
export type ReferenceResponseItem = z.infer<typeof ReferenceResponseItemSchema>;

export const CreateReferenceCheckSchema = z.object({
  candidateId: z.string().trim().min(1).max(128),
  refereeEmail: z.string().trim().email().max(254),
  expectedCompanyDomain: z.string().trim().min(1).max(253),
  channel: ReferenceCheckChannelSchema.default("AI_VOICE"),
  responses: z.array(ReferenceResponseItemSchema).min(1).max(20),
  summaryLatencySec: z.number().min(0).default(45),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateReferenceCheckSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  channel: ReferenceCheckChannelSchema.optional(),
  responses: z.array(ReferenceResponseItemSchema).min(1).max(20).optional(),
  summaryLatencySec: z.number().min(0).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteReferenceCheckSchema = z.object({
  id: z.string().uuid(),
});

export type CreateReferenceCheckInput = z.input<typeof CreateReferenceCheckSchema>;
export type CreateReferenceCheckParsed = z.output<typeof CreateReferenceCheckSchema>;

export interface ReferenceCheckPayload {
  candidateId: string;
  refereeEmail: string;
  refereeDomain: string;
  expectedCompanyDomain: string;
  domainVerified: boolean;
  channel: ReferenceCheckChannel;
  flowMode: ReferenceCheckFlowMode;
  responses: ReferenceResponseItem[];
  responseCount: number;
  overallReferenceScorePct: number;
  summaryLatencySec: number;
  withinSummarySla: boolean;
  referenceRiskFlags: ReferenceRiskFlag[];
  dossierDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type ReferenceCheckRow = CoreStateRow<ReferenceCheckPayload>;
