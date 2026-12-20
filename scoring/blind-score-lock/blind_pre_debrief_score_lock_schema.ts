import { z } from "zod";

export const BLIND_SCORE_LOCK_FEATURE_ID = "R04-F71";
export const BLIND_SCORE_LOCK_EVENT_TYPE =
  "com.vitatalent.r04.blind_pre_debrief_score_lock.v1";

export const InterviewerScorecardEntrySchema = z.object({
  interviewerId: z.string().trim().min(1).max(128),
  submittedAt: z.string().datetime().nullable(),
  rating: z.number().int().min(1).max(5).nullable(),
  evidenceQuotes: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
});

export const CreateBlindScoreLockSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  loopId: z.string().trim().min(1).max(128),
  aiCompositeScore: z.number().min(0).max(100),
  interviewers: z.array(InterviewerScorecardEntrySchema).min(2).max(15),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateBlindScoreLockSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  submitInterviewerId: z.string().trim().min(1).max(128).optional(),
  submitRating: z.number().int().min(1).max(5).optional(),
  submitEvidenceQuotes: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  unlockInterviewerId: z.string().trim().min(1).max(128).optional(),
  reviewerNotes: z.string().trim().max(2000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export type InterviewerScorecardEntry = z.infer<typeof InterviewerScorecardEntrySchema>;
export type CreateBlindScoreLockParsed = z.infer<typeof CreateBlindScoreLockSchema>;
export type UpdateBlindScoreLockParsed = z.infer<typeof UpdateBlindScoreLockSchema>;

export interface BlindScoreLockPayload {
  candidateSessionId: string;
  loopId: string;
  aiCompositeScore: number | null;
  interviewers: InterviewerScorecardEntry[];
  submittedCount: number;
  pendingCount: number;
  allSubmitted: boolean;
  debriefUnlocked: boolean;
  peerScoresHiddenForViewer: boolean;
  unauthorizedPeerReadsBlockedCount: number;
  anchoringRiskEliminatedPct: number;
  lockMode: "R22_STRICT_BLIND_LOCK" | "LOCAL_GUARD_FALLBACK";
  degradedMode: boolean;
  protocolDigestSha256: string;
  reviewerNotes?: string;
}
