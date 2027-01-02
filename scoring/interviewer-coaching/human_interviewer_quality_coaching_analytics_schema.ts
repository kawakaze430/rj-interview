import { z } from "zod";
import { revision } from "../../core/review/access";

export const INTERVIEWER_COACHING_FEATURE_ID = "R04-F50" as const;
export const INTERVIEWER_COACHING_EVENT_TYPE =
  "com.vitatalent.r04.human_interviewer_quality_coaching_analytics.v1" as const;
export const INTERVIEWER_COACHING_EVENT_SOURCE =
  "/api/v2/rj_interview/human-interviewer-quality-coaching-analytics" as const;
export const INTERVIEWER_COACHING_TABLE_NAME = "rj_interview_interviewer_coaching_f50" as const;
export const POST_CALL_SLA_MS = 5000;

export const DiarizedTurnSchema = z.strictObject({
  turnId: z.string().trim().min(1).max(120),
  speaker: z.enum(["INTERVIEWER", "CANDIDATE"]),
  durationSec: z.number().min(0).max(3600),
  utterance: z.string().trim().min(1).max(4000),
  rubricDimensionTag: z.string().trim().max(120).optional(),
});

export const CreateInterviewerCoachingSchema = z.strictObject({
  consent: z.literal(true),
  source: z.strictObject({
    provider: z.enum(["R10","R27"]), endedAt: z.number().int().positive(),
    allowR38: z.boolean(), signature: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional(),
  interviewSessionId: z.string().trim().min(1).max(128),
  expectedRubricDimensions: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  turns: z.array(DiarizedTurnSchema).min(1).max(500),
  privateDigestOnly: z.literal(true).default(true),
});

export const update = z.discriminatedUnion("action", [
  z.strictObject({ ...revision, action: z.literal("note"), reviewerNotes: z.string().trim().min(1).max(1000) }),
  z.strictObject({ ...revision, action: z.literal("withdraw") }),
]);
export type Edit = z.output<typeof update>;
export type Setup = z.output<typeof CreateInterviewerCoachingSchema>;
export type CreateInterviewerCoachingParsed = Setup & { interviewerId: string };
export type DiarizedTurn = z.infer<typeof DiarizedTurnSchema>;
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
  classifier?: "RULES" | "R38" | "FALLBACK";
  postCallMs?: number;
  analysisLatencyMs: number;
  withinPostCallSla: boolean;
  digestChecksumSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}
