import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const CALIBRATION_CONSENSUS_FEATURE_ID = "R04-F44" as const;
export const CALIBRATION_CONSENSUS_EVENT_TYPE =
  "com.vitatalent.r04.hiring_committee_calibration_consensus_room.v1" as const;
export const CALIBRATION_CONSENSUS_EVENT_SOURCE =
  "/api/v2/rj_interview/hiring-committee-calibration-consensus-room" as const;
export const CALIBRATION_CONSENSUS_TABLE_NAME =
  "rj_interview_calibration_consensus_f44" as const;
export const PACKET_RENDER_SLA_MS = 400;

export const CommitteeVoteSchema = z.enum([
  "STRONG_HIRE",
  "HIRE",
  "LEAN_NO_HIRE",
  "NO_HIRE",
]);

export const ConsensusDecisionSchema = z.enum([
  "APPROVE_HIRE",
  "CALIBRATION_REQUIRED",
  "DECLINE",
]);

export const CalibrationRoomModeSchema = z.enum([
  "LIVE_CALIBRATION_ROOM",
  "ASYNC_READ_ONLY_PACKET_FALLBACK",
]);

export const RoundScorecardSchema = z.object({
  roundId: z.string().trim().min(1).max(120),
  interviewerId: z.string().trim().min(1).max(120),
  scoreNormalized: z.number().min(0).max(100),
  vote: CommitteeVoteSchema,
  submittedBeforeLock: z.boolean(),
  evidenceClipUrls: z.array(z.string().trim().url().max(500)).max(20).default([]),
});

export const CreateCalibrationConsensusSchema = z.object({
  candidateLoopId: z.string().trim().min(1).max(160),
  preMeetingScoreLockEnforced: z.boolean().default(true),
  roundScorecards: z.array(RoundScorecardSchema).min(1).max(10),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateCalibrationConsensusSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  preMeetingScoreLockEnforced: z.boolean().optional(),
  roundScorecards: z.array(RoundScorecardSchema).min(1).max(10).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteCalibrationConsensusSchema = z.object({
  id: z.string().uuid(),
});

export type CommitteeVote = z.infer<typeof CommitteeVoteSchema>;
export type ConsensusDecision = z.infer<typeof ConsensusDecisionSchema>;
export type CalibrationRoomMode = z.infer<typeof CalibrationRoomModeSchema>;
export type RoundScorecard = z.infer<typeof RoundScorecardSchema>;
export type CreateCalibrationConsensusInput = z.input<typeof CreateCalibrationConsensusSchema>;
export type CreateCalibrationConsensusParsed = z.output<typeof CreateCalibrationConsensusSchema>;

export interface VoteTally {
  strongHire: number;
  hire: number;
  leanNoHire: number;
  noHire: number;
}

export interface VoteLedgerEntry {
  index: number;
  roundId: string;
  interviewerId: string;
  scoreNormalized: number;
  vote: CommitteeVote;
  submittedBeforeLock: boolean;
  prevHash: string;
  entryHash: string;
}

export interface CalibrationConsensusPayload {
  candidateLoopId: string;
  preMeetingScoreLockEnforced: boolean;
  roomMode: CalibrationRoomMode;
  averageScore: number;
  voteTally: VoteTally;
  consensusDecision: ConsensusDecision;
  voteLedger: VoteLedgerEntry[];
  roundScorecards: RoundScorecard[];
  packetRenderLatencyMs: number;
  withinPacketRenderSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type CalibrationConsensusRow = CoreStateRow<CalibrationConsensusPayload>;
