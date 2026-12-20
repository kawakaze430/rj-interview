import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  LOW_BW_RECOVERY_TABLE_NAME,
  MAX_SURVIVED_DISCONNECT_SEC,
  OPUS_FALLBACK_KBPS,
  type CreateLowBwRecoveryParsed,
  type LowBwRecoveryPayload,
} from "./low_bandwidth_audio_first_resilience_recovery_schema";

export function createLowBwRecoverySupabaseRepository(): CoreStateRepository<LowBwRecoveryPayload> {
  return createSupabaseStateRepository<LowBwRecoveryPayload>(LOW_BW_RECOVERY_TABLE_NAME);
}

export function buildLowBwRecoveryPayload(
  input: CreateLowBwRecoveryParsed,
  tenantId: string,
  degradedMode: boolean,
): LowBwRecoveryPayload {
  const isConstrained =
    degradedMode || input.networkProfile === "3G" || input.networkProfile === "FLAKY_WIFI";
  const mediaMode: LowBwRecoveryPayload["mediaMode"] = degradedMode
    ? "OFFLINE_INDEXEDDB_CHECKPOINT"
    : isConstrained
      ? "OPUS_16KBPS_AUDIO_FIRST"
      : "VIDEO_HD";
  const targetBitrateKbps = isConstrained ? OPUS_FALLBACK_KBPS : 1200;

  const bufferedSet = new Set(input.bufferedTurnIds);
  const replayedSet = new Set(input.replayedTurnIds);
  let lostTurnsCount = 0;
  for (const id of bufferedSet) {
    if (!replayedSet.has(id)) lostTurnsCount += 1;
  }

  const codeStateIntact =
    !input.codeSnapshotSha256 ||
    !input.reconnectedCodeSnapshotSha256 ||
    input.codeSnapshotSha256 === input.reconnectedCodeSnapshotSha256;

  const checkpointDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    lastQuestionId: input.lastQuestionId,
    bufferedTurnIds: input.bufferedTurnIds,
    replayedTurnIds: input.replayedTurnIds,
    codeSnapshotSha256: input.codeSnapshotSha256 ?? null,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    networkProfile: input.networkProfile,
    mediaMode,
    targetBitrateKbps,
    disconnectDurationSec: input.disconnectDurationSec,
    withinDisconnectSurvivalWindow: input.disconnectDurationSec <= MAX_SURVIVED_DISCONNECT_SEC,
    bufferedTurnsCount: bufferedSet.size,
    replayedTurnsCount: replayedSet.size,
    lostTurnsCount,
    codeStateIntact,
    zeroStateLoss: lostTurnsCount === 0 && codeStateIntact,
    lastQuestionId: input.lastQuestionId,
    checkpointDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
