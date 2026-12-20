import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const INTERVIEWER_COACHING_FEATURE_ID = "R04-F50" as const;
export const INTERVIEWER_COACHING_EVENT_TYPE =
  "com.vitatalent.r04.human_interviewer_quality_coaching_analytics.v1" as const;
export const INTERVIEWER_COACHING_EVENT_SOURCE =
  "/api/v2/rj_interview/human-interviewer-quality-coaching-analytics" as const;
export const INTERVIEWER_COACHING_TABLE_NAME = "rj_interview_interviewer_coaching_f50" as const;
export const POST_CALL_SLA_MS = 5000;

export const DiarizedTurnSchema = z.object({
  turnId: z.string().trim().min(1).max(120),
  speaker: z.enum(["INTERVIEWER", "CANDIDATE"]),
  durationSec: z.number().min(0).max(3600),
  utterance: z.string().trim().min(1).max(4000),
  rubricDimensionTag: z.string().trim().max(120).optional(),
});

export const CreateInterviewerCoachingSchema = z.object({
  interviewerId: z.string().trim().min(1).max(128),
  interviewSessionId: z.string().trim().min(1).max(128),
  expectedRubricDimensions: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  turns: z.array(DiarizedTurnSchema).min(1).max(500),
  privateDigestOnly: z.boolean().default(true),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateInterviewerCoachingSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteInterviewerCoachingSchema = z.object({
  id: z.string().uuid(),
});

export type DiarizedTurn = z.infer<typeof DiarizedTurnSchema>;
export type CreateInterviewerCoachingInput = z.input<typeof CreateInterviewerCoachingSchema>;
export type CreateInterviewerCoachingParsed = z.output<typeof CreateInterviewerCoachingSchema>;

export interface FlaggedUtterance {
  turnId: string;
  flagType: "LEGAL_RISK_PROTECTED_CLASS" | "LEADING_QUESTION";
  matchedRule: string;
}

export interface InterviewerCoachingPayload {
  interviewerId: string;
  interviewSessionId: string;
  analyticsMode: "FULL_TRANSCRIPT_AUDITOR" | "TALK_RATIO_ONLY_FALLBACK";
  privateDigestOnly: boolean;
  interviewerTalkPct: number;
  candidateTalkPct: number;
  rubricCoveragePct: number;
  legalRiskFlagsCount: number;
  leadingQuestionFlagsCount: number;
  flaggedUtterances: FlaggedUtterance[];
  interviewerQualityScorePct: number;
  coachingDigestSummary: string;
  analysisLatencyMs: number;
  withinPostCallSla: boolean;
  digestChecksumSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type InterviewerCoachingRow = CoreStateRow<InterviewerCoachingPayload>;
