import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const SIGNAL_CONTRADICTION_FEATURE_ID = "R04-F51" as const;
export const SIGNAL_CONTRADICTION_EVENT_TYPE =
  "com.vitatalent.r04.multi_round_signal_synthesis_contradiction_detector.v1" as const;
export const SIGNAL_CONTRADICTION_EVENT_SOURCE =
  "/api/v2/rj_interview/multi-round-signal-synthesis-contradiction-detector" as const;
export const SIGNAL_CONTRADICTION_TABLE_NAME = "rj_interview_signal_contradictions_f51" as const;
export const RATING_DIVERGENCE_THRESHOLD = 25;

export const RoundSignalSchema = z.object({
  roundId: z.string().trim().min(1).max(120),
  roundType: z.enum(["AI_SCREEN", "CODING", "SYSTEM_DESIGN", "BEHAVIORAL", "BAR_RAISER"]),
  skillKey: z.string().trim().min(1).max(120),
  normalizedRating: z.number().min(0).max(100),
  claimPolarity: z.enum(["POSITIVE", "NEGATIVE", "NEUTRAL"]).default("NEUTRAL"),
  transcriptTimestampSec: z.number().min(0).max(86400),
  quoteExcerpt: z.string().trim().min(1).max(600),
});

export const CreateSignalContradictionSchema = z.object({
  candidateLoopId: z.string().trim().min(1).max(128),
  signals: z.array(RoundSignalSchema).min(2).max(200),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateSignalContradictionSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteSignalContradictionSchema = z.object({
  id: z.string().uuid(),
});

export type RoundSignal = z.infer<typeof RoundSignalSchema>;
export type CreateSignalContradictionInput = z.input<typeof CreateSignalContradictionSchema>;
export type CreateSignalContradictionParsed = z.output<typeof CreateSignalContradictionSchema>;

export interface DetectedContradiction {
  skillKey: string;
  contradictionType: "CLAIM_POLARITY_CONFLICT" | "SKILL_RATING_DIVERGENCE";
  roundAId: string;
  roundBId: string;
  ratingDelta: number;
  timestampASec: number;
  timestampBSec: number;
  quoteA: string;
  quoteB: string;
}

export interface SignalContradictionPayload {
  candidateLoopId: string;
  synthesisMode: "CROSS_ROUND_GRAPH_VERIFIER" | "NUMERIC_DIVERGENCE_ONLY_FALLBACK";
  roundsAnalyzedCount: number;
  skillsEvaluatedCount: number;
  contradictionsCount: number;
  contradictions: DetectedContradiction[];
  debriefFocusSkills: string[];
  synthesisDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type SignalContradictionRow = CoreStateRow<SignalContradictionPayload>;
