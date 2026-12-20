import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CALIBRATION_CONSENSUS_TABLE_NAME,
  PACKET_RENDER_SLA_MS,
  type CalibrationConsensusPayload,
  type ConsensusDecision,
  type CreateCalibrationConsensusParsed,
  type RoundScorecard,
  type VoteLedgerEntry,
  type VoteTally,
} from "./hiring_committee_calibration_consensus_room_schema";

const GENESIS_HASH = "0".repeat(64);

export function createCalibrationConsensusSupabaseRepository(): CoreStateRepository<CalibrationConsensusPayload> {
  return createSupabaseStateRepository<CalibrationConsensusPayload>(
    CALIBRATION_CONSENSUS_TABLE_NAME,
  );
}

export function enforcePreMeetingScoreLock(
  preMeetingScoreLockEnforced: boolean,
  roundScorecards: RoundScorecard[],
): void {
  if (!preMeetingScoreLockEnforced) {
    return;
  }
  const lateSubmissions = roundScorecards.filter((card) => !card.submittedBeforeLock);
  if (lateSubmissions.length > 0) {
    throw new DomainError(
      "SCORE_LOCK_VIOLATION",
      "One or more round scorecards were submitted after the pre-meeting score lock.",
      400,
      {
        violatingRoundIds: lateSubmissions.map((card) => card.roundId),
        violatingInterviewerIds: lateSubmissions.map((card) => card.interviewerId),
      },
    );
  }
}

export function computeConsensusEvaluation(roundScorecards: RoundScorecard[]): {
  averageScore: number;
  voteTally: VoteTally;
  consensusDecision: ConsensusDecision;
} {
  let weightedSum = 0;
  let totalWeight = 0;
  const voteTally: VoteTally = {
    strongHire: 0,
    hire: 0,
    leanNoHire: 0,
    noHire: 0,
  };

  for (const card of roundScorecards) {
    const evidenceWeight = 1 + Math.min(card.evidenceClipUrls.length, 3) * 0.1;
    weightedSum += card.scoreNormalized * evidenceWeight;
    totalWeight += evidenceWeight;

    if (card.vote === "STRONG_HIRE") {
      voteTally.strongHire += 1;
    } else if (card.vote === "HIRE") {
      voteTally.hire += 1;
    } else if (card.vote === "LEAN_NO_HIRE") {
      voteTally.leanNoHire += 1;
    } else {
      voteTally.noHire += 1;
    }
  }

  const averageScore = totalWeight > 0 ? Number((weightedSum / totalWeight).toFixed(2)) : 0;
  const positiveVotes = voteTally.strongHire + voteTally.hire;
  const negativeVotes = voteTally.leanNoHire + voteTally.noHire;

  let consensusDecision: ConsensusDecision;
  if (voteTally.noHire > 0 && (voteTally.noHire >= positiveVotes || averageScore < 50)) {
    consensusDecision = "DECLINE";
  } else if (positiveVotes > negativeVotes && voteTally.noHire === 0 && averageScore >= 70) {
    consensusDecision = "APPROVE_HIRE";
  } else {
    consensusDecision = "CALIBRATION_REQUIRED";
  }

  return { averageScore, voteTally, consensusDecision };
}

export function buildImmutableVoteLedger(
  tenantId: string,
  candidateLoopId: string,
  roundScorecards: RoundScorecard[],
): VoteLedgerEntry[] {
  let prevHash = GENESIS_HASH;
  return roundScorecards.map((card, index) => {
    const entryHash = computeSha256Hex({
      tenantId,
      candidateLoopId,
      index,
      roundId: card.roundId,
      interviewerId: card.interviewerId,
      scoreNormalized: card.scoreNormalized,
      vote: card.vote,
      submittedBeforeLock: card.submittedBeforeLock,
      prevHash,
    });

    const entry: VoteLedgerEntry = {
      index,
      roundId: card.roundId,
      interviewerId: card.interviewerId,
      scoreNormalized: card.scoreNormalized,
      vote: card.vote,
      submittedBeforeLock: card.submittedBeforeLock,
      prevHash,
      entryHash,
    };
    prevHash = entryHash;
    return entry;
  });
}

export function buildCalibrationConsensusPayload(
  input: CreateCalibrationConsensusParsed,
  tenantId: string,
  degradedMode: boolean,
): CalibrationConsensusPayload {
  enforcePreMeetingScoreLock(input.preMeetingScoreLockEnforced, input.roundScorecards);

  const startedAt = performance.now();
  const evaluation = computeConsensusEvaluation(input.roundScorecards);
  const voteLedger = buildImmutableVoteLedger(
    tenantId,
    input.candidateLoopId,
    input.roundScorecards,
  );
  const packetRenderLatencyMs = Number(Math.max(0, performance.now() - startedAt).toFixed(2));

  return {
    candidateLoopId: input.candidateLoopId,
    preMeetingScoreLockEnforced: input.preMeetingScoreLockEnforced,
    roomMode: degradedMode ? "ASYNC_READ_ONLY_PACKET_FALLBACK" : "LIVE_CALIBRATION_ROOM",
    averageScore: evaluation.averageScore,
    voteTally: evaluation.voteTally,
    consensusDecision: evaluation.consensusDecision,
    voteLedger,
    roundScorecards: input.roundScorecards,
    packetRenderLatencyMs,
    withinPacketRenderSla: packetRenderLatencyMs < PACKET_RENDER_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
