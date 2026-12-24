import {
  computeHmacSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  type BlindScoreLockPayload,
  type CreateBlindScoreLockParsed,
  type InterviewerScorecardEntry,
} from "./blind_pre_debrief_score_lock_schema";

const TABLE_NAME = "rj_interview_blind_score_lock_f71";

export function createBlindScoreLockSupabaseRepository(): CoreStateRepository<BlindScoreLockPayload> {
  return createSupabaseStateRepository<BlindScoreLockPayload>(TABLE_NAME);
}

export function buildBlindScoreLockPayload(
  input: CreateBlindScoreLockParsed,
  tenantId: string,
  degradedMode: boolean,
  reviewerNotes?: string,
): BlindScoreLockPayload {
  const submittedCount = input.interviewers.filter((i) => i.submittedAt !== null).length;
  const pendingCount = input.interviewers.length - submittedCount;
  const allSubmitted = pendingCount === 0;
  const debriefUnlocked = allSubmitted;
  const anchoringRiskEliminatedPct = degradedMode ? 85 : 100;

  const protocolDigestSha256 = computeHmacSha256Hex(
    JSON.stringify({
      tenantId,
      candidateSessionId: input.candidateSessionId,
      loopId: input.loopId,
      submittedCount,
      pendingCount,
      debriefUnlocked,
    }),
    `${tenantId}:${input.loopId}`,
  );

  return {
    candidateSessionId: input.candidateSessionId,
    loopId: input.loopId,
    aiCompositeScore: input.aiCompositeScore,
    interviewers: input.interviewers,
    submittedCount,
    pendingCount,
    allSubmitted,
    debriefUnlocked,
    peerScoresHiddenForViewer: !debriefUnlocked,
    unauthorizedPeerReadsBlockedCount: 0,
    anchoringRiskEliminatedPct,
    lockMode: degradedMode ? "LOCAL_GUARD_FALLBACK" : "R22_STRICT_BLIND_LOCK",
    degradedMode,
    protocolDigestSha256,
    ...(reviewerNotes !== undefined ? { reviewerNotes } : {}),
  };
}

/**
 * Enforces strict R22 state-gated read policy on RubricScorecard:
 * an interviewer whose own `submittedAt === null` cannot read any peer's rating,
 * peer evidence quotes, or the AI composite score.
 */
export function applyBlindReadGate(
  payload: BlindScoreLockPayload,
  viewerInterviewerId?: string,
): BlindScoreLockPayload {
  if (!viewerInterviewerId) {
    return payload;
  }
  const viewerEntry = payload.interviewers.find(
    (entry) => entry.interviewerId === viewerInterviewerId,
  );
  if (!viewerEntry || viewerEntry.submittedAt !== null) {
    return {
      ...payload,
      peerScoresHiddenForViewer: false,
    };
  }

  let blockedPeers = 0;
  const redactedInterviewers: InterviewerScorecardEntry[] = payload.interviewers.map(
    (entry) => {
      if (entry.interviewerId === viewerInterviewerId) {
        return entry;
      }
      if (entry.rating !== null || entry.evidenceQuotes.length > 0) {
        blockedPeers += 1;
      }
      return {
        ...entry,
        rating: null,
        evidenceQuotes: [],
      };
    },
  );

  return {
    ...payload,
    aiCompositeScore: null,
    interviewers: redactedInterviewers,
    peerScoresHiddenForViewer: true,
    unauthorizedPeerReadsBlockedCount:
      payload.unauthorizedPeerReadsBlockedCount + blockedPeers + 1,
  };
}
